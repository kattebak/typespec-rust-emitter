import { STATUS_CODES } from "node:http";
import { getToolEffect } from "@kattebak/typespec-mcp-emitter";
import {
	getDoc,
	isErrorModel,
	type ModelProperty,
	type Program,
	type Type,
} from "@typespec/compiler";
import {
	getAllHttpServices,
	type HttpOperation,
	type HttpOperationParameter,
	type HttpOperationResponse,
	type HttpPayloadBody,
	resolveRequestVisibility,
	Visibility,
} from "@typespec/http";
import { resolveOperationId } from "@typespec/openapi";
import { reportDiagnostic } from "./lib.js";
import { claimName, toPascalCase, toTypeName } from "./names.js";
import {
	type Declaration,
	type Field,
	fieldsOf,
	findMark,
	hasMark,
	type Payload,
	type TypeRef,
	TypeResolver,
} from "./types.js";

export interface Parameter {
	/** The field of the request that holds the value. */
	field: string;
	/** The name in the path, the query or the headers. */
	name: string;
	place: "Path" | "Query" | "JoinedQuery" | "Header";
}

export interface Answer extends Payload {
	/** The Rust pattern of the statuses it has. */
	statuses: string;
	range: { start: number; end: number };
	name: string;
	isRefusal: boolean;
	/** The @body property, when it has a @failureCount itself. */
	failures?: ModelProperty;
	/** What has a mark in a place where a command can't use it. */
	misplaced: { failureCount: string[]; unixTime: string[] };
}

/** What an operation does on the server. `Destroy` can be impossible to undo. */
export type Effect = "Read" | "Change" | "Destroy";

export interface Operation {
	/** The operation id of the OpenAPI emitter, which servers put in their logs. */
	id: string;
	http: HttpOperation;
	effect: Effect;
	/** The struct of its parameters and its body. */
	request: Declaration;
	parameters: Parameter[];
	body?: { field: string; contentType: string; type: TypeRef };
	answers: Answer[];
}

export interface Contract {
	/** Every type the operations send or answer, by Rust name. */
	types: Declaration[];
	operations: Operation[];
}

export function resolveContract(program: Program): Contract {
	const resolver = new TypeResolver(program);
	const [services] = getAllHttpServices(program);
	const all = services.flatMap(({ operations }) => operations);
	const names = all.map(({ operation }) => operation.name);
	const operations = all.map((http) => {
		const { name } = http.operation;
		const isShared = names.indexOf(name) !== names.lastIndexOf(name);
		const prefix = isShared ? `${http.container.name} ` : "";
		return resolveOperation(program, resolver, http, prefix + name);
	});
	return { types: resolver.declarations(), operations };
}

function resolveOperation(
	program: Program,
	resolver: TypeResolver,
	http: HttpOperation,
	name: string,
): Operation {
	const { operation, verb, responses } = http;
	const visibility = resolveRequestVisibility(program, operation, verb);
	const owner = operation.name;
	// The content type comes from the body.
	const parameters = http.parameters.parameters.filter(
		({ type, name }) =>
			type !== "header" || name.toLowerCase() !== "content-type",
	);
	const fields: Field[] = parameters.map(({ param }) => ({
		name: param.name,
		doc: getDoc(program, param),
		type: resolver.property(param, visibility, { owner, member: param.name }),
		optional: param.optional,
		source: param,
	}));

	const { body } = http.parameters;
	const type = resolver.body(body, visibility, { owner, member: "Body" });
	const effect = resolveEffect(
		program,
		resolver,
		http,
		visibility,
		fields,
		type,
	);
	const taken = new Set(fields.map((field) => field.name));
	const field = claimName("body", taken, "Value");
	if (type) {
		const optional = body?.property?.optional ?? false;
		fields.push({ name: field, type, optional });
	}
	const answers = responses
		.map((response) => resolveAnswer(program, resolver, response, owner))
		.sort((a, b) => rank(a) - rank(b));
	if (verb === "head" && answers.some(({ body }) => body)) {
		reportDiagnostic(program, {
			code: "unsupported-type",
			format: { type: `The body in an answer to the HEAD of ${owner}` },
			target: operation,
		});
	}
	return {
		id: resolveOperationId(program, operation),
		http,
		effect,
		request: {
			name: toTypeName(name),
			doc: getDoc(program, operation),
			shape: { kind: "struct", fields },
		},
		parameters: parameters.map((parameter, index) =>
			resolveParameter(program, parameter, fields[index]),
		),
		body: body && type && { field, contentType: body.contentTypes[0], type },
		answers,
	};
}

/**
 * What the contract says it does. Without a mark, only a GET or a HEAD is sure to do no
 * harm. A field with a @harmlessWhen says that any other value does some.
 */
function resolveEffect(
	program: Program,
	resolver: TypeResolver,
	{ operation, verb, parameters }: HttpOperation,
	visibility: Visibility,
	fields: Field[],
	body: TypeRef | undefined,
): Effect {
	const known = [...fields, ...fieldsOf(body)];
	// The body itself, and the content type that comes from it, are no fields.
	const others = [
		...parameters.parameters.map(({ param }) => param),
		...(parameters.body?.property ? [parameters.body.property] : []),
	].filter((property) => fields.every(({ source }) => source !== property));
	const lost = [
		...others
			.filter((property) => findMark(property, "@harmlessWhen"))
			.map(({ name }) => name),
		...insideOf(known, parameters.body, body).flatMap((type) =>
			resolver.marked(type, visibility, "@harmlessWhen"),
		),
	];
	reportMisplaced(program, "@harmlessWhen", operation, lost);
	if (known.some((field) => hasMark(field, "@harmlessWhen"))) return "Destroy";
	const isGet = verb === "get" || verb === "head";
	return getToolEffect(program, operation) ?? (isGet ? "Read" : "Destroy");
}

/** What is in the fields a command knows, or in a body that isn't a struct of fields. */
function insideOf(
	known: Field[],
	payload: HttpPayloadBody | undefined,
	body: TypeRef | undefined,
): Type[] {
	const types = known.flatMap(({ source }) => (source ? [source.type] : []));
	return payload && fieldsOf(body).length === 0
		? [...types, payload.type]
		: types;
}

/** A mark that a command can't find would be lost without a word. */
export function reportMisplaced(
	program: Program,
	mark: "@failureCount" | "@harmlessWhen" | "@unixTime",
	operation: HttpOperation["operation"],
	names: string[],
): void {
	for (const name of new Set(names)) {
		reportDiagnostic(program, {
			code: "misplaced-mark",
			messageId: mark,
			format: { name, operation: operation.name },
			target: operation,
		});
	}
}

function resolveParameter(
	program: Program,
	parameter: HttpOperationParameter,
	{ name: field, type }: Field,
): Parameter {
	const { name, param } = parameter;
	const isList = type.kind === "list";
	const isValue = isPlain(isList ? type.of : type);
	if (parameter.type === "query" && isValue) {
		const place = isList && !parameter.explode ? "JoinedQuery" : "Query";
		return { field, name, place };
	}
	if (parameter.type === "header" && isValue) {
		return { field, name, place: "Header" };
	}
	if (
		parameter.type === "path" &&
		isValue &&
		!isList &&
		!param.optional &&
		parameter.style === "simple" &&
		!parameter.allowReserved
	) {
		return { field, name, place: "Path" };
	}
	reportDiagnostic(program, {
		code: "unsupported-type",
		format: { type: `The parameter ${name}, which isn't one plain value,` },
		target: param,
	});
	return { field, name, place: "Query" };
}

/** Whether the type is one text or number, which fits in an address or a header. */
function isPlain(type: TypeRef): boolean {
	if (type.kind === "builtin") {
		return type.name !== "()" && type.name !== "serde_json::Value";
	}
	if (type.kind !== "declared") return false;
	const { kind } = type.declaration.shape;
	return kind === "newtype" || kind === "enum";
}

function resolveAnswer(
	program: Program,
	resolver: TypeResolver,
	response: HttpOperationResponse,
	owner: string,
): Answer {
	const { type, statusCodes, responses } = response;
	const payloads = responses.map((content) =>
		resolver.answer(response, content, owner),
	);
	const [payload, ...others] = payloads;
	if (others.some((other) => !isSame(payload.type, other.type))) {
		reportDiagnostic(program, {
			code: "unsupported-type",
			format: {
				type: `The answer ${statusName(statusCodes)} of ${owner}, which has more than one form,`,
			},
			target: type,
		});
	}
	const failureCount = responses.flatMap(({ body, headers = {} }) => [
		...Object.values(headers)
			.filter((header) => findMark(header, "@failureCount"))
			.map(({ name }) => name),
		...insideOf(fieldsOf(payload.body), body, payload.body).flatMap((type) =>
			resolver.marked(type, Visibility.Read, "@failureCount"),
		),
	]);
	const unixTime = responses.flatMap(({ body }) =>
		body ? resolver.markedInJson(body.type, Visibility.Read, "@unixTime") : [],
	);
	const isRefusal =
		statusCodes === "*"
			? isErrorModel(program, type)
			: firstStatus(statusCodes) >= 400;
	return {
		...payload,
		contentTypes: payloads.flatMap(({ contentTypes }) => contentTypes),
		statuses:
			typeof statusCodes === "object"
				? `${statusCodes.start}..=${statusCodes.end}`
				: String(statusCodes).replace("*", "_"),
		range: statusRange(statusCodes, isRefusal),
		name: statusName(statusCodes),
		isRefusal,
		failures: responses
			.flatMap(({ body }) => body?.property ?? [])
			.find((property) => findMark(property, "@failureCount")),
		misplaced: { failureCount, unixTime },
	};
}

type Statuses = HttpOperationResponse["statusCodes"];

function firstStatus(statuses: Exclude<Statuses, "*">): number {
	return typeof statuses === "object" ? statuses.start : statuses;
}

/** The refusals of `*` start at 400, so that a redirect isn't one the contract has. */
function statusRange(statuses: Statuses, isRefusal: boolean): Answer["range"] {
	if (statuses === "*") return { start: isRefusal ? 400 : 100, end: 599 };
	return typeof statuses === "object"
		? statuses
		: { start: statuses, end: statuses };
}

/** 404 gives `NotFound`. */
function statusName(statuses: Statuses): string {
	if (statuses === "*") return "Default";
	const phrase = STATUS_CODES[firstStatus(statuses)];
	return typeof statuses === "object" || !phrase
		? `Status${firstStatus(statuses)}`
		: toPascalCase(phrase);
}

function isSame(a: TypeRef | undefined, b: TypeRef | undefined): boolean {
	if (a?.kind === "declared" && b?.kind === "declared") {
		return a.declaration === b.declaration;
	}
	if (a?.kind === "builtin" && b?.kind === "builtin") return a.name === b.name;
	return a === b;
}

/** One status comes before a range, and a range before every other status. */
function rank({ statuses }: Answer): number {
	return statuses === "_" ? 2 : Number(statuses.includes("="));
}
