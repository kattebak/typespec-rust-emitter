import { readFile, writeFile } from "node:fs/promises";
import { argv } from "node:process";
import { toTypeName } from "../src/names.js";

/**
 * Writes samples of every schema in an OpenAPI 3.1 document, and the Rust table
 * that sends a sample through the type of its schema. The document comes from
 * TypeSpec's own emitter, so the samples don't depend on the types they test.
 */

interface Schema {
	$ref?: string;
	additionalProperties?: Schema;
	allOf?: Schema[];
	anyOf?: Schema[];
	discriminator?: { mapping?: Record<string, string> };
	enum?: unknown[];
	items?: Schema;
	oneOf?: Schema[];
	properties?: Record<string, Schema>;
	required?: string[];
	type?: string | string[];
}

const [name, directory] = argv.slice(2);
const { components } = JSON.parse(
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
	number: [0.5],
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
	const mapping = Object.values(schema.discriminator?.mapping ?? {});
	const derived = mapping.map(($ref) => ({ $ref }));
	const variants =
		derived.length > 0 ? derived : (schema.anyOf ?? schema.oneOf);
	if (variants) {
		const reached = depth > FULL_DEPTH ? variants.slice(-1) : variants;
		return reached.flatMap((variant) => sample(variant, newer, depth + 1));
	}
	if (schema.enum) {
		const isText = typeof schema.enum[0] === "string";
		const isClosed = !newer || typeof schema.enum[0] === "boolean";
		const added = isText ? "from-a-newer-server" : 999;
		return isClosed ? schema.enum : [...schema.enum, added];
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

function sampleAll(newer: boolean): [string, string][] {
	return Object.entries(schemas).flatMap(([schema, definition]) => {
		const samples = sample(definition, newer).map((value) =>
			JSON.stringify(value),
		);
		return [...new Set(samples)].map((json): [string, string] => [
			schema,
			json,
		]);
	});
}

const known = sampleAll(false);
const seen = new Set(known.map((pair) => pair.join(" ")));
const newer = sampleAll(true).filter((pair) => !seen.has(pair.join(" ")));

const arms = Object.keys(schemas).map((schema) => {
	const type = toTypeName(schema.split(".").pop() as string);
	return `        ${JSON.stringify(schema)} => through::<contract::types::${type}>(json),`;
});
const table = `use crate::{through, Outcome, ${name} as contract};

pub fn send(schema: &str, json: &str) -> serde_json::Result<Outcome> {
    match schema {
${arms.join("\n")}
        _ => unreachable!("{schema}"),
    }
}
`;

await writeFile(`${directory}/known.json`, JSON.stringify(known));
await writeFile(`${directory}/newer.json`, JSON.stringify(newer));
await writeFile(`${directory}/samples.rs`, table);
console.log(
	`${name}: ${arms.length} schemas, ${known.length} samples, ${newer.length} from a newer server`,
);
