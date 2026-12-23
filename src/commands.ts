import {
	getNotToolReason,
	getToolEffect,
} from "@kattebak/typespec-mcp-emitter";
import {
	getDoc,
	getMaxItems,
	getMaxLength,
	getMaxValue,
	getMinItems,
	getMinLength,
	getMinValue,
	getSummary,
	isSecret,
	type ModelProperty,
	type Program,
	serializeValueAsJson,
	type Type,
} from "@typespec/compiler";
import { getExtensions } from "@typespec/openapi";
import { reportDiagnostic, stateKeys } from "./lib.js";
import { claimName, toKebabCase, toSentence } from "./names.js";
import type { Answer, Operation } from "./operations.js";
import type { Field, Member, TypeRef } from "./types.js";

export interface Range {
	min?: number;
	max?: number;
}

export type Kind =
	| ({ kind: "Text" } & Range)
	| ({ kind: "Integer" } & Range)
	| ({ kind: "Float" } & Range)
	| { kind: "Choice"; members: Member[] }
	| { kind: "Boolean" }
	| { kind: "Secret" }
	| { kind: "Json" };

export interface Argument {
	name: string;
	/** The field that gets the value, or the whole body when absent. */
	field?: string;
	place: "Path" | "Parameter" | "Body";
	doc?: string;
	kind: Kind;
	isRequired: boolean;
	/** How many values it takes, when it takes a list. */
	items?: Range;
	/** The value the command sends when there is none. */
	fallback?: string;
	/** The argument that sends `null`. */
	clearedBy?: string;
}

export interface Command {
	/** The words of the command, such as `labels list`. */
	name: string;
	doc: string;
	operation: Operation;
	/** What it does on the server. `Destroy` needs a yes before it goes on. */
	effect: "Read" | "Change" | "Destroy";
	permission?: string;
	arguments: Argument[];
	/**
	 * The parameter and the field of the answer that hold the token of the next page. Only
	 * for an operation that changes nothing, because each page sends it again.
	 */
	page?: { parameter: string; field: string };
	/** The type of the items, when the answer is a list, and the field that holds them. */
	items?: { field?: string; type: TypeRef };
	columns: string[];
	/** The fields that count what the server didn't do, each with the statuses of its answer. */
	failures: { range: Answer["range"]; field: string }[];
}

/** Arguments the runtime adds to commands itself. */
const TAKEN_ARGUMENTS = ["help", "input", "json", "version", "yes"];

/** Every operation is a command, except where the contract gives a reason why not. */
export function resolveCommands(
	program: Program,
	all: Operation[],
	permissionExtension?: string,
): Command[] {
	const operations = all.filter(
		({ http }) => getNotToolReason(program, http.operation) === undefined,
	);
	const names = nameCommands(program, operations);
	const commands = operations.map((operation, index) =>
		resolveCommand(program, operation, names[index], permissionExtension),
	);
	return commands.sort((a, b) => (a.name < b.name ? -1 : 1));
}

function resolveCommand(
	program: Program,
	operation: Operation,
	name: string,
	permissionExtension?: string,
): Command {
	const { http, request, body } = operation;
	const target = http.operation;
	const answers = operation.answers.filter(({ isRefusal }) => !isRefusal);
	const answer = answers[0]?.body;
	const answered = fieldsOf(answer);
	// Without a mark, only a GET or a HEAD is sure to do no harm.
	const isGet = http.verb === "get" || http.verb === "head";
	const effect = getToolEffect(program, target) ?? (isGet ? "Read" : "Destroy");
	const token = answered.find(isPageToken);
	const parameter = fieldsOf({ kind: "declared", declaration: request }).find(
		isPageToken,
	);
	const page =
		effect === "Read" && parameter && token
			? { parameter: parameter.name, field: token.name }
			: undefined;
	const items = findItems(answer, token);
	const columns: string[] =
		program.stateMap(stateKeys.commandColumns).get(target) ?? [];
	const known = fieldsOf(items?.type).map((field) => field.name);
	for (const column of columns.filter((own) => !known.includes(own))) {
		reportDiagnostic(program, {
			code: "unknown-command-column",
			format: { operation: target.name, column },
			target,
		});
	}

	const about = [getSummary(program, target), getDoc(program, target)];
	if (!about.some(Boolean)) {
		about.push(toSentence(target.name), docOf(items?.type ?? answers[0]?.type));
	}
	const taken = new Set(TAKEN_ARGUMENTS);
	const parameters = operation.parameters.flatMap(({ field, place }, index) => {
		const source = shapeFields(request.shape)[index];
		if (page && source === parameter) return [];
		const argument = resolveArgument(program, source, taken);
		return [
			{
				...argument,
				field,
				place: place === "Path" ? ("Path" as const) : ("Parameter" as const),
			},
		];
	});
	return {
		name,
		doc: about.filter(Boolean).join("\n\n"),
		operation,
		effect,
		permission:
			permissionExtension &&
			getExtensions(program, target).get(permissionExtension as `x-${string}`),
		arguments: [...parameters, ...bodyArguments(program, body?.type, taken)],
		page,
		items,
		columns,
		failures: resolveFailures(program, answers),
	};
}

/** A count that can be absent or isn't a number would hide a failure. */
function resolveFailures(
	program: Program,
	answers: Answer[],
): Command["failures"] {
	return answers.flatMap(({ body, range }) => {
		const counts = fieldsOf(body).filter((field) =>
			hasMark(field, "@failureCount"),
		);
		for (const { name, type, optional, source } of counts) {
			const { kind } = resolveKind(program, type, source);
			if (source && (optional || kind !== "Integer")) {
				reportDiagnostic(program, {
					code: "invalid-failure-count",
					format: { name },
					target: source,
				});
			}
		}
		return counts.map(({ name }) => ({ range, field: name }));
	});
}

/** The fields of a struct are arguments of their own. Any other body is one. */
function bodyArguments(
	program: Program,
	type: TypeRef | undefined,
	taken: Set<string>,
): Argument[] {
	if (!type) return [];
	if (type.kind === "declared" && type.declaration.shape.kind === "struct") {
		return type.declaration.shape.fields.map((field) => ({
			...resolveArgument(program, field, taken),
			field: field.name,
		}));
	}
	return [
		resolveArgument(program, { name: "body", type, optional: false }, taken),
	];
}

function resolveArgument(
	program: Program,
	field: Field,
	taken: Set<string>,
): Argument {
	const { source } = field;
	const isNullable = field.type.kind === "option";
	const type = field.type.kind === "option" ? field.type.of : field.type;
	const item = type.kind === "list" ? type.of : type;
	const itemKind = resolveKind(program, item, source);
	// A list of structures is one JSON value.
	const isList = type.kind === "list" && itemKind.kind !== "Json";
	const kind: Kind =
		type.kind === "list" && !isList ? { kind: "Json" } : itemKind;
	const plain = toKebabCase(source?.name ?? field.name);
	const name = kind.kind === "Secret" ? `${plain}-file` : plain;
	const fallback =
		source && !field.optional && !isList
			? resolveFallback(program, source, kind)
			: undefined;
	return {
		name: claimName(name, taken, "-value"),
		place: "Body",
		doc: field.doc ?? docOf(item),
		kind,
		isRequired: !field.optional && fallback === undefined,
		items: isList
			? {
					min: limit(program, getMinItems, source),
					max: limit(program, getMaxItems, source),
				}
			: undefined,
		fallback,
		// A JSON value can be `null` itself.
		clearedBy:
			isNullable && kind.kind !== "Json"
				? claimName(`no-${plain}`, taken, "-value")
				: undefined,
	};
}

/** A default as the text of an argument, because the server wants the field anyway. */
function resolveFallback(
	program: Program,
	source: ModelProperty,
	kind: Kind,
): string | undefined {
	const { defaultValue, type } = source;
	if (!defaultValue) return undefined;
	const value = serializeValueAsJson(program, defaultValue, type);
	if (kind.kind === "Json") return JSON.stringify(value);
	return value === null ? undefined : String(value);
}

function resolveKind(
	program: Program,
	type: TypeRef,
	source: ModelProperty | undefined,
): Kind {
	const shape = type.kind === "declared" ? type.declaration.shape : undefined;
	if (shape?.kind === "enum" && shape.of === "string" && !shape.isOpen) {
		return { kind: "Choice", members: shape.members };
	}
	const name = baseName(type);
	if (name === "bool") return { kind: "Boolean" };
	if (name === "String") {
		if (source && isSecretText(program, source)) return { kind: "Secret" };
		return {
			kind: "Text",
			min: limit(program, getMinLength, source),
			max: limit(program, getMaxLength, source),
		};
	}
	if (!name || !/^[iuf]\d/.test(name)) return { kind: "Json" };
	return {
		kind: name.startsWith("f") ? "Float" : "Integer",
		min: limit(program, getMinValue, source),
		max: limit(program, getMaxValue, source),
	};
}

/** The Rust type of a plain value, whatever the contract calls it. */
function baseName(type: TypeRef): string | undefined {
	if (type.kind === "builtin") return type.name;
	if (type.kind !== "declared") return undefined;
	const { shape } = type.declaration;
	if (shape.kind === "newtype") return shape.of;
	if (shape.kind !== "enum") return undefined;
	return shape.of === "string" ? "String" : "i64";
}

function isSecretText(program: Program, source: ModelProperty): boolean {
	return isSecret(program, source) || isSecret(program, source.type);
}

/** The limit on a property, or else on its type or a type below that one. */
function limit(
	program: Program,
	get: (program: Program, target: Type) => number | undefined,
	type: Type | undefined,
): number | undefined {
	if (!type) return undefined;
	const own = get(program, type);
	if (own !== undefined) return own;
	switch (type.kind) {
		case "ModelProperty":
			return limit(program, get, type.type);
		case "Scalar":
			return limit(program, get, type.baseScalar);
		case "Model":
			return limit(program, get, type.indexer?.value);
		case "Union": {
			const [first, ...others] = [...type.variants.values()]
				.map((variant) => variant.type)
				.filter((variant) => variant.kind !== "Intrinsic");
			return others.length === 0 ? limit(program, get, first) : undefined;
		}
		default:
			return undefined;
	}
}

function shapeFields(shape: Operation["request"]["shape"]): Field[] {
	return shape.kind === "struct" ? shape.fields : [];
}

function fieldsOf(type: TypeRef | undefined): Field[] {
	return type?.kind === "declared" ? shapeFields(type.declaration.shape) : [];
}

function docOf(type: TypeRef | undefined): string | undefined {
	return type?.kind === "declared" ? type.declaration.doc : undefined;
}

function hasMark(field: Field, mark: string): boolean {
	return Boolean(
		field.source?.decorators.some(
			({ definition }) => definition?.name === mark,
		),
	);
}

function isPageToken(field: Field): boolean {
	return hasMark(field, "@continuationToken");
}

/**
 * The items of an answer that is a list: the array itself, or the only list in it.
 * An object with a list between its other fields isn't one.
 */
function findItems(
	answer: TypeRef | undefined,
	token: Field | undefined,
): Command["items"] {
	if (answer?.kind === "list") return { type: answer.of };
	const fields = fieldsOf(answer);
	const lists = fields.filter(({ type }) => type.kind === "list");
	const marked = lists.find((field) => hasMark(field, "@pageItems"));
	const isList = lists.length === 1 && (token || fields.length === 1);
	const found = marked ?? (isList ? lists[0] : undefined);
	return found?.type.kind === "list"
		? { field: found.name, type: found.type.of }
		: undefined;
}

/** The names from the contract, and for the other operations one from its address. */
function nameCommands(program: Program, operations: Operation[]): string[] {
	const marks: Map<unknown, string> = program.stateMap(stateKeys.commandName);
	const names = operations.map(
		({ http }) => marks.get(http.operation) ?? deriveName(http),
	);
	const result = names.map((name, index) => {
		const { operation } = operations[index].http;
		const isShared = names.indexOf(name) !== names.lastIndexOf(name);
		if (marks.has(operation) || !isShared) return name;
		// The operation that is about this very thing keeps the name.
		const [verb, ...rest] = toKebabCase(operation.name).split("-");
		const thing = rest.join("-");
		return name.startsWith(thing) ? name : `${thing} ${verb}`;
	});
	for (const [index, name] of result.entries()) {
		if (result.indexOf(name) === index) continue;
		reportDiagnostic(program, {
			code: "duplicate-command-name",
			format: { name },
			target: operations[index].http.operation,
		});
	}
	return result;
}

/**
 * `listLabels` at `/labels` gives `labels list`, and `reportSpam` at
 * `/messages/report-spam` gives `messages report-spam`.
 */
function deriveName({ operation, path }: Operation["http"]): string {
	const own = toKebabCase(operation.name);
	const segments = path
		.split("/")
		.filter((segment) => !segment.includes("{"))
		.map(toKebabCase)
		.filter(Boolean);
	const last = segments.pop();
	if (!last) return own;
	const parent = segments.pop();
	if (parent && `${own}-`.startsWith(`${last}-`)) return `${parent} ${last}`;
	return `${last} ${own.split("-")[0]}`;
}
