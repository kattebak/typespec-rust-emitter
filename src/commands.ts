import { getNotToolReason } from "@kattebak/typespec-mcp-emitter";
import {
	type EnumValue,
	getMaxItemsAsNumeric,
	getMaxLengthAsNumeric,
	getMaxValueAsNumeric,
	getMinItemsAsNumeric,
	getMinLengthAsNumeric,
	getMinValueAsNumeric,
	getSummary,
	type Interface,
	isSecret,
	type ModelProperty,
	type Namespace,
	type Numeric,
	type Program,
	serializeValueAsJson,
	type Type,
	type Operation as TypeSpecOperation,
	type Value,
} from "@typespec/compiler";
import { $ } from "@typespec/compiler/typekit";
import type { HttpVerb } from "@typespec/http";
import { getExtensions } from "@typespec/openapi";
import { readDoc } from "./help.js";
import { reportDiagnostic, stateKeys } from "./lib.js";
import { checkMarks } from "./marks.js";
import { claimName, toKebabCase, toSentence } from "./names.js";
import type { Answer, Contract, Operation } from "./operations.js";
import {
	baseName,
	type Field,
	fieldsOf,
	findMark,
	hasMark,
	isNumber,
	type Member,
	type TypeRef,
	variantFieldsOf,
} from "./types.js";

export interface Range {
	min?: Numeric;
	max?: Numeric;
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
	/** The argument that sends a list without values. */
	emptiedBy?: { name: string; doc: string };
	/** The values, as JSON, with which the operation erases or sends nothing. */
	harmless?: { values: string[]; isWhenAbsent: boolean };
	/** Whether only a person can confirm a value that isn't harmless. */
	needsPerson: boolean;
	/** The property of the contract. */
	source?: ModelProperty;
}

export interface Command {
	/** The words of the command, such as `labels list`. */
	name: string;
	doc: string;
	operation: Operation;
	permissions: string[];
	arguments: Argument[];
	/**
	 * The parameter and the field of the answer that hold the token of the next page. Only
	 * for an operation that changes nothing, because each page sends it again.
	 */
	page?: { parameter: string; field: string };
	/** The type of the items, when the answer is a list, and the field that holds them. */
	items?: { field?: string; type: TypeRef };
	columns: string[];
	/**
	 * What says that the server failed or didn't do a part, each with the statuses of its
	 * answer. It is a field of the body, or the whole body.
	 */
	failures: {
		range: Answer["range"];
		name: string;
		isBody: boolean;
		/** The values, as JSON, that are a failure. Without any it counts or lists them. */
		values: string[];
		source?: ModelProperty;
	}[];
}

/** Arguments the runtime adds to commands itself. */
const TAKEN_ARGUMENTS = ["help", "input", "json", "version", "yes"];

/** Every operation is a command, except where the contract gives a reason why not. */
export function resolveCommands(
	program: Program,
	contract: Contract,
	permissionExtension?: string,
): Command[] {
	const operations = contract.operations.filter(
		({ http: { operation } }) =>
			getNotToolReason(program, operation) === undefined &&
			!isNotCommand(program, operation),
	);
	const names = nameCommands(program, operations);
	const commands = operations.map((operation, index) =>
		resolveCommand(program, operation, names[index], permissionExtension),
	);
	checkMarks(program, contract, commands);
	return commands.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Whether the operation, or what it is in, has a @notCommand. */
function isNotCommand(
	program: Program,
	target: TypeSpecOperation | Interface | Namespace,
): boolean {
	const owner =
		(target.kind === "Operation" ? target.interface : undefined) ??
		target.namespace;
	const marks = program.stateMap(stateKeys.notCommand);
	// An interface has the operations of those it extends, so it has their mark too.
	const isMarked = (own: typeof target): boolean =>
		marks.has(own) ||
		(own.kind === "Interface" && own.sourceInterfaces.some(isMarked));
	return (
		isMarked(target) || (owner !== undefined && isNotCommand(program, owner))
	);
}

function resolveCommand(
	program: Program,
	operation: Operation,
	name: string,
	permissionExtension?: string,
): Command {
	const { http, effect, request, body } = operation;
	const target = http.operation;
	const answers = operation.answers.filter(({ isRefusal }) => !isRefusal);
	const answer = answers[0]?.body;
	const answered = fieldsOf(answer);
	const token = answered.find(isPageToken);
	const sent = fieldsOf({ kind: "declared", declaration: request });
	const parameter = sent.find(isPageToken);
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

	const about = [getSummary(program, target), readDoc(program, target)];
	if (!about.some(Boolean)) {
		about.push(toSentence(target.name), docOf(items?.type ?? answers[0]?.type));
	}
	const taken = new Set(TAKEN_ARGUMENTS);
	const parameters = operation.parameters.flatMap(({ field, place }, index) => {
		const source = sent[index];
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
	const all = [
		...parameters,
		...bodyArguments(program, body?.type, taken, http.verb),
	];
	return {
		name,
		doc: about.filter(Boolean).join("\n\n"),
		operation,
		permissions: resolvePermissions(program, target, permissionExtension),
		// Last, so that no argument of the contract gets another name.
		arguments: all.map((argument) => ({
			...argument,
			emptiedBy: resolveEmptiedBy(argument, taken, http.verb === "patch"),
		})),
		page,
		items,
		columns,
		failures: resolveFailures(program, answers),
	};
}

/** An address or a header can't tell a list without values from no list. */
function resolveEmptiedBy(
	{ name, place, items, isRequired }: Argument,
	taken: Set<string>,
	isPatch: boolean,
): Argument["emptiedBy"] {
	if (place !== "Body" || !items || !canBeEmpty(items)) return undefined;
	const doc = isRequired
		? "Send an empty list"
		: `Send an empty list. Without this and --${name}, ${withoutList(isPatch)}`;
	return { name: claimName(`empty-${name}`, taken, "-value"), doc };
}

function canBeEmpty({ min }: Range): boolean {
	return min === undefined || min.asNumber() === 0;
}

/** In a patch, a field that isn't there keeps the value it has. */
function withoutList(isPatch: boolean): string {
	return isPatch ? "the server keeps what it has" : "no list is sent";
}

/** A list, or one text with spaces between them like the `scope` of OAuth. */
function resolvePermissions(
	program: Program,
	target: TypeSpecOperation,
	extension = "",
): string[] {
	const found = getExtensions(program, target).get(extension as `x-${string}`);
	return [found ?? []]
		.flat()
		.flatMap((text) => String(text).split(/\s+/))
		.filter(Boolean);
}

/** A count that can be absent, or that is neither a number nor a list, would hide a failure. */
function resolveFailures(
	program: Program,
	answers: Answer[],
): Command["failures"] {
	return answers.flatMap(({ body, range, source: { responses } }) => {
		const counts = fieldsOf(body)
			.filter((field) => hasMark(field, "@failureCount"))
			.map((field) => ({ ...field, isBody: false }));
		const whole = responses
			.flatMap((response) => response.body?.property ?? [])
			.find((property) => findMark(property, "@failureCount"));
		if (body && whole) {
			const { name, optional } = whole;
			counts.push({
				...{ name, type: body, optional, source: whole },
				isBody: true,
			});
		}
		for (const { name, type, optional, source } of counts) {
			const { kind } = resolveKind(program, type, source);
			const isCount = kind === "Integer" || type.kind === "list";
			if (source && (optional || !isCount)) {
				reportDiagnostic(program, {
					code: "invalid-failure-count",
					format: { name },
					target: source,
				});
			}
		}
		const failing = [
			...fieldsOf(body),
			...variantFieldsOf(body).filter(({ isTag }) => isTag),
		].flatMap(({ name, source }) => {
			const values = source ? resolveFailing(program, source) : [];
			return values.length > 0
				? [{ range, name, isBody: false, values, source }]
				: [];
		});
		return [
			...counts.map(({ name, isBody, source }) => ({
				...{ range, name, isBody, source },
				values: [],
			})),
			...failing,
		];
	});
}

/** A value that the field can't have would hide a failure. */
function resolveFailing(program: Program, source: ModelProperty): string[] {
	const { literal, type } = $(program);
	const values = findMark(source, "@failsWhen")?.args ?? [];
	return values.map(({ value, jsValue }) => {
		const json = toJson(program, value as Value, source);
		const isMember = (value as Value).valueKind === "EnumValue";
		const own = isMember
			? (value as EnumValue).value
			: literal.create(jsValue as string | number | boolean);
		if (!type.isAssignableTo(own, source.type, source)) {
			reportDiagnostic(program, {
				code: "invalid-fails-when",
				format: { name: source.name, value: json },
				target: source,
			});
		}
		return json;
	});
}

/** The fields of a struct are arguments of their own. Any other body is one. */
function bodyArguments(
	program: Program,
	type: TypeRef | undefined,
	taken: Set<string>,
	verb: HttpVerb,
): Argument[] {
	if (!type) return [];
	if (type.kind === "declared" && type.declaration.shape.kind === "struct") {
		return type.declaration.shape.fields.map((field) => ({
			...resolveArgument(program, field, taken, verb),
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
	verb?: HttpVerb,
): Argument {
	const isPatch = verb === "patch";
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
	const items =
		type.kind === "list"
			? {
					min: limit(program, getMinItemsAsNumeric, source),
					max: limit(program, getMaxItemsAsNumeric, source),
				}
			: undefined;
	// In a patch or a put the default would replace the value that the server has.
	const isChange = isPatch || verb === "put";
	const fallback =
		source && !field.optional && !isList && !isChange
			? resolveFallback(program, source, kind)
			: undefined;
	const note =
		!isList && items && canBeEmpty(items) && field.optional
			? `[] sends an empty list. Without this, ${withoutList(isPatch)}.`
			: undefined;
	const harmless = source && resolveHarmless(program, source, isPatch);
	const needsPerson = Boolean(harmless && hasMark(field, "@needsPerson"));
	const is = harmless?.isWhenAbsent ? "is" : "is given as";
	const warning = needsPerson
		? `Unless this ${is} ${harmless?.values.join(" or ")}, a person has to confirm it in a terminal, and --yes doesn't count.`
		: undefined;
	return {
		name: claimName(name, taken, "-value"),
		place: "Body",
		doc: [field.doc ?? docOf(item), note, warning].filter(Boolean).join("\n\n"),
		kind,
		isRequired: !field.optional && fallback === undefined,
		items: isList ? items : undefined,
		fallback,
		// A JSON value can be `null` itself.
		clearedBy:
			isNullable && kind.kind !== "Json"
				? claimName(`no-${plain}`, taken, "-value")
				: undefined,
		harmless,
		needsPerson,
		source,
	};
}

/** In a patch, a field that isn't there keeps the value it has, whatever its default is. */
function resolveHarmless(
	program: Program,
	source: ModelProperty,
	isPatch: boolean,
): Argument["harmless"] {
	const mark = findMark(source, "@harmlessWhen");
	if (!mark) return undefined;
	const { defaultValue } = source;
	const values = mark.args.map(({ value }) =>
		toJson(program, value as Value, source),
	);
	const absent = defaultValue && toJson(program, defaultValue, source);
	return {
		values,
		isWhenAbsent: !isPatch && absent !== undefined && values.includes(absent),
	};
}

/**
 * A value as JSON, with every digit of a number. The compiler gives `null` for a number that
 * JavaScript can't hold, and `null` is a value of its own.
 */
function toJson(program: Program, value: Value, source: ModelProperty): string {
	const json = serializeValueAsJson(program, value, source);
	if (value.valueKind === "NumericValue" && typeof json !== "string") {
		return value.value.toString();
	}
	if (json === undefined || !isExact(value)) {
		reportDiagnostic(program, {
			code: "unsupported-type",
			format: { type: `A value of "${source.name}" that JSON can't hold` },
			target: source,
		});
	}
	return JSON.stringify(json ?? null);
}

/** Whether JavaScript can hold every number in a list or a structure. */
function isExact(value: Value): boolean {
	switch (value.valueKind) {
		case "ArrayValue":
			return value.values.every(isExactInside);
		case "ObjectValue":
			return [...value.properties.values()].every((own) =>
				isExactInside(own.value),
			);
		default:
			return true;
	}
}

function isExactInside(value: Value): boolean {
	return value.valueKind === "NumericValue"
		? value.value.asNumber() !== null
		: isExact(value);
}

/** A default as the text of an argument, because the server wants the field anyway. */
function resolveFallback(
	program: Program,
	source: ModelProperty,
	kind: Kind,
): string | undefined {
	const { defaultValue } = source;
	if (!defaultValue) return undefined;
	const json = toJson(program, defaultValue, source);
	if (kind.kind === "Json") return json;
	if (json === "null") return undefined;
	return json.startsWith('"') ? JSON.parse(json) : json;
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
			min: limit(program, getMinLengthAsNumeric, source),
			max: limit(program, getMaxLengthAsNumeric, source),
		};
	}
	if (!name || !isNumber(type)) return { kind: "Json" };
	return {
		kind: name.startsWith("f") ? "Float" : "Integer",
		min: limit(program, getMinValueAsNumeric, source),
		max: limit(program, getMaxValueAsNumeric, source),
	};
}

function isSecretText(program: Program, source: ModelProperty): boolean {
	return isSecret(program, source) || isSecret(program, source.type);
}

/** The limit on a property, or else on its type or a type below that one. */
function limit(
	program: Program,
	get: (program: Program, target: Type) => Numeric | undefined,
	type: Type | undefined,
): Numeric | undefined {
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

function docOf(type: TypeRef | undefined): string | undefined {
	return type?.kind === "declared" ? type.declaration.doc : undefined;
}

function isPageToken(field: Field): boolean {
	return hasMark(field, "@continuationToken");
}

/**
 * The items of an answer that is a list: the array itself, or the only list in it next to
 * those of failures. An object with a list between its other fields isn't one.
 */
function findItems(
	answer: TypeRef | undefined,
	token: Field | undefined,
): Command["items"] {
	if (answer?.kind === "list") return { type: answer.of };
	const fields = fieldsOf(answer);
	const lists = fields.filter(({ type }) => type.kind === "list");
	const marked = lists.find((field) => hasMark(field, "@pageItems"));
	const plain = lists.filter((field) => !hasMark(field, "@failureCount"));
	const isList = plain.length === 1 && (token || fields.length === 1);
	const found = marked ?? (isList ? plain[0] : undefined);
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
