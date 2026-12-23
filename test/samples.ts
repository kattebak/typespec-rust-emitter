import { readFile, writeFile } from "node:fs/promises";
import { argv } from "node:process";
import { toPascalCase, toTypeName } from "../src/names.js";

/**
 * Writes samples of every schema, body and answer in an OpenAPI 3.1 document, and
 * the Rust table that sends a sample through its type. The document comes from
 * TypeSpec's own emitter, so the samples don't depend on the types they test.
 */

/**
 * The Rust type of each body and answer that OpenAPI describes in place. It is
 * written by hand, because OpenAPI doesn't have the name.
 */
const INLINE: Record<string, string> = {
	"getCalendarFeedIcal 200": "GetCalendarFeedIcalResponse200",
	"getCalendarFeedIcal 304": "GetCalendarFeedIcalResponse304",
	"getCalendarFeedIcal 404": "GetCalendarFeedIcalResponse404",
	"groom 200": "Vec<String>",
	"list 200": "PagePet",
	"listCalendarSuggestions 200": "ResultListCalendarSuggestionResponse",
	"listFilters 200": "ResultListFilterResponse",
	"listLabels 200": "ResultListLabelResponse",
	"listMessageCalendarSuggestions 200": "ResultListCalendarSuggestionResponse",
	"listSidebar 200": "ResultListSidebarRow",
	"microsoftOAuthCallback 302": "MicrosoftOAuthCallbackResponse302",
	"rename 200": "RenameResponse200",
	"rename body": "RenameBody",
	"searchAddresses 200": "ResultListAddressResponse",
	"story 200": "StoryResponse200",
	"updateMessageFlags 200": "UpdateMessageFlagsResponse",
	"visits 200": "PageVisit",
};

interface Schema {
	$ref?: string;
	additionalProperties?: Schema;
	allOf?: Schema[];
	anyOf?: Schema[];
	enum?: unknown[];
	items?: Schema;
	properties?: Record<string, Schema>;
	required?: string[];
	type?: string | string[];
}

interface Content {
	content?: Record<string, { schema: Schema }>;
	headers?: Record<string, { required?: boolean; schema: Schema }>;
}

interface Operation {
	operationId: string;
	requestBody?: Content;
	responses: Record<string, Content>;
}

/** A schema and the Rust type that has to hold its values. */
interface Target {
	name: string;
	rust: string;
	schema: Schema;
}

const [name, directory] = argv.slice(2);
const { components, paths } = JSON.parse(
	await readFile(`${directory}/openapi.json`, "utf8"),
);
const schemas: Record<string, Schema> = components.schemas;

/** Deeper than this an object only has its complete and its smallest form. */
const VARIED_DEPTH = 2;

/** Deeper than this a value is as small as it can be, which ends recursion. */
const FULL_DEPTH = 4;

const SCALARS: Record<string, unknown[]> = {
	boolean: [true, false],
	integer: [1],
	null: [null],
	number: [0.9999999999999999],
	string: ["x"],
};

function resolve(schema: Schema): Schema {
	return schema.$ref
		? schemas[decodeURIComponent(schema.$ref.split("/").pop() as string)]
		: schema;
}

/** Puts the properties of the models it extends next to its own. */
function flatten(schema: Schema): Schema {
	const parents = (schema.allOf ?? []).map((parent) =>
		flatten(resolve(parent)),
	);
	const all = [...parents, schema];
	return {
		...parents[0],
		...schema,
		properties: Object.assign({}, ...all.map((part) => part.properties)),
		required: all.flatMap((part) => part.required ?? []),
	};
}

/**
 * The samples of one schema: the first is complete, each other one changes one
 * thing. With `newer`, every enum also has a value the contract doesn't name.
 */
function sample(reference: Schema, newer: boolean, depth = 0): unknown[] {
	const schema = resolve(reference);
	if (schema.anyOf) {
		const reached = depth > FULL_DEPTH ? schema.anyOf.slice(-1) : schema.anyOf;
		return reached.flatMap((variant) => sample(variant, newer, depth + 1));
	}
	if (schema.enum) {
		const isText = typeof schema.enum[0] === "string";
		const added = isText ? "from-a-newer-server" : 999;
		return newer ? [...schema.enum, added] : schema.enum;
	}
	if (Array.isArray(schema.type)) {
		return schema.type.flatMap((type) =>
			sample({ ...schema, type }, newer, depth),
		);
	}
	if (schema.type === "array") {
		if (depth > FULL_DEPTH) return [[]];
		const [first, ...others] = sample(schema.items ?? {}, newer, depth + 1);
		return [[first], [], ...others.map((item) => [item])];
	}
	if (schema.type === "object") return sampleObject(schema, newer, depth);
	return SCALARS[schema.type ?? ""] ?? [{ any: ["thing", 1] }, null];
}

function sampleObject(
	schema: Schema,
	newer: boolean,
	depth: number,
): unknown[] {
	const {
		properties = {},
		required = [],
		additionalProperties,
	} = flatten(schema);
	const present = Object.entries(properties).filter(
		([key]) => depth <= FULL_DEPTH || required.includes(key),
	);
	const values = present.map(
		([key, property]) => [key, sample(property, newer, depth + 1)] as const,
	);
	const complete = Object.fromEntries(
		values.map(([key, [first]]) => [key, first]),
	);
	if (additionalProperties) {
		complete.added = sample(additionalProperties, newer, depth + 1)[0];
	}
	const smallest = Object.fromEntries(
		required.map((key) => [key, complete[key]]),
	);
	const changed = values.flatMap(([key, [, ...others]]) =>
		others.map((value) => ({ ...complete, [key]: value })),
	);
	return [complete, ...(depth <= VARIED_DEPTH ? changed : []), smallest];
}

/** The named schemas, and the enums that a field of one describes in place. */
function namedTargets(): Target[] {
	return Object.entries(schemas).flatMap(([key, schema]) => {
		const rust = toTypeName(key.split(".").pop() as string);
		const enums = Object.entries(schema.properties ?? {}).filter(
			([, property]) => property.enum,
		);
		return [
			{ name: key, rust, schema },
			...enums.map(([field, property]) => ({
				name: `${key}.${field}`,
				rust: rust + toPascalCase(field),
				schema: property,
			})),
		];
	});
}

function inlineTargets(): Target[] {
	const operations = Object.values(paths).flatMap((path) =>
		Object.values(path as Record<string, Operation>),
	);
	return operations.flatMap(({ operationId, requestBody, responses }) => {
		const operation = operationId.split("_").pop();
		const contents = {
			...responses,
			...(requestBody && { body: requestBody }),
		};
		return Object.entries(contents).flatMap(([part, content]) => {
			const schema = inlineSchema(content);
			if (!schema) return [];
			const name = `${operation} ${part}`;
			if (!INLINE[name]) throw new Error(`INLINE has no Rust type for ${name}`);
			return [{ name, rust: INLINE[name], schema }];
		});
	});
}

/** An answer with headers or text is an object of its headers and its body. */
function inlineSchema({ content = {}, headers }: Content): Schema | undefined {
	const [[mime, body] = [], ...others] = Object.entries(content);
	if (others.length > 0) throw new Error("An answer has one content type");
	if (!headers && (!mime || mime.endsWith("json"))) {
		return body?.schema.$ref ? undefined : body?.schema;
	}
	const entries = Object.entries(headers ?? {});
	return {
		type: "object",
		properties: {
			...Object.fromEntries(entries.map(([key, { schema }]) => [key, schema])),
			...(body && { body: body.schema }),
		},
		required: [
			...entries.filter(([, { required }]) => required).map(([key]) => key),
			...(body ? ["body"] : []),
		],
	};
}

const targets = [...namedTargets(), ...inlineTargets()];

function sampleAll(newer: boolean): [string, string][] {
	return targets.flatMap((target) => {
		const samples = sample(target.schema, newer).map((value) =>
			JSON.stringify(value),
		);
		return [...new Set(samples)].map((json): [string, string] => [
			target.name,
			json,
		]);
	});
}

/** Whether the contract names every value, so that none of them is unknown. */
function isClosed({ enum: values, anyOf = [] }: Schema): boolean {
	const isUnion = anyOf.length > 0;
	return Boolean(
		values || (isUnion && anyOf.every((arm) => resolve(arm).type === "object")),
	);
}

const known = sampleAll(false);
const seen = new Set(known.map((pair) => pair.join(" ")));
const newer = sampleAll(true).filter((pair) => !seen.has(pair.join(" ")));

const arms = targets.map(({ name: target, rust, schema }) => {
	const type = rust.startsWith("Vec<") ? rust : `contract::types::${rust}`;
	const isUnknown = isClosed(schema)
		? `|value| matches!(value, ${type}::Unknown(_))`
		: "|_| false";
	return `        ${JSON.stringify(target)} => through::<${type}>(json, ${isUnknown}),`;
});
const table = `use crate::{through, Outcome, ${name} as contract};

pub fn send(target: &str, json: &str) -> serde_json::Result<Outcome> {
    match target {
${arms.join("\n")}
        _ => unreachable!("{target}"),
    }
}
`;

await writeFile(`${directory}/known.json`, JSON.stringify(known));
await writeFile(`${directory}/newer.json`, JSON.stringify(newer));
await writeFile(`${directory}/samples.rs`, table);
console.log(
	`${name}: ${Object.keys(schemas).length} schemas, ${inlineTargets().length} inline, ${known.length} samples, ${newer.length} from a newer server`,
);
