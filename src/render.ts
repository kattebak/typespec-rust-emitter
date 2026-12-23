import { claimName, toFieldName, toPascalCase } from "./names.js";
import type { Declaration, Field, Literal, Shape, TypeRef } from "./types.js";

/** The longest list of arguments rustfmt keeps on one line in an attribute. */
const ATTRIBUTE_WIDTH = 70;

const DERIVES = "Debug, Clone, PartialEq, Serialize, Deserialize";

export function renderTypes(declarations: Declaration[]): string {
	const body = declarations.map(renderDeclaration).join("\n");
	const imports = [
		"use super::runtime::{integer_enum, newtype, string_enum, tagged_union};",
		"use serde::{Deserialize, Serialize};",
		"use std::collections::BTreeMap;",
	];
	return `${imports.join("\n")}\n\n${body}`;
}

function renderDeclaration(declaration: Declaration): string {
	const { name, doc, shape } = declaration;
	switch (shape.kind) {
		case "newtype": {
			const derives = newtypeDerives(shape.of);
			return `newtype! {\n${renderDoc(doc, 1)}    #[derive(${derives})]\n    pub struct ${name}(${shape.of});\n}\n`;
		}
		case "enum":
			return `${shape.of}_enum! {\n${renderDoc(doc, 1)}    pub enum ${name} {\n${renderMembers(shape)}    }\n}\n`;
		case "union":
			return `tagged_union! {\n${renderDoc(doc, 1)}    pub enum ${name} by ${renderLiteral(shape.tag)} {\n${renderVariants(shape)}    }\n}\n`;
		case "struct":
			return `${renderDoc(doc, 0)}#[derive(${DERIVES})]\npub struct ${name} {${renderFields(declaration, shape)}}\n`;
	}
}

function newtypeDerives(inner: string): string {
	if (inner === "String") return "Eq, Hash, PartialOrd, Ord";
	const isFloat = inner === "f32" || inner === "f64";
	return isFloat ? "Copy, PartialOrd" : "Copy, Eq, Hash, PartialOrd, Ord";
}

function renderMembers({ members }: Extract<Shape, { kind: "enum" }>): string {
	const taken = new Set(["Self", "Unknown"]);
	return members
		.map(({ name, doc, value }) => {
			const variant = claimName(toPascalCase(name), taken, "Value");
			return `${renderDoc(doc, 2)}        ${variant} = ${renderLiteral(value)},\n`;
		})
		.join("");
}

function renderVariants({
	tag,
	variants,
}: Extract<Shape, { kind: "union" }>): string {
	const taken = new Set(["Self", "Unknown"]);
	return variants
		.map(({ name, doc, tags, type }) => {
			const variant = claimName(toPascalCase(name), taken, "Value");
			const values = tags.map(renderLiteral).join(" | ");
			return `${renderDoc(doc, 2)}        ${values} => ${variant}(${renderType(type)}, ${fieldOf(type, tag)}),\n`;
		})
		.join("");
}

/** The Rust name of the field that has this name in JSON. */
function fieldOf(type: TypeRef, wireName: string): string {
	if (type.kind !== "declared" || type.declaration.shape.kind !== "struct") {
		throw new Error(`No struct has the field ${wireName}`);
	}
	const { fields } = type.declaration.shape;
	const index = fields.findIndex(({ name }) => name === wireName);
	return fieldNames(fields)[index];
}

function fieldNames(fields: Field[]): string[] {
	const taken = new Set<string>();
	return fields.map(({ name }) =>
		claimName(toFieldName(name), taken, "_value"),
	);
}

function renderFields(
	owner: Declaration,
	{ fields, additional }: Extract<Shape, { kind: "struct" }>,
): string {
	const names = fieldNames(fields);
	const lines = fields.map((field, index) =>
		renderField(owner, field, names[index]),
	);
	if (additional) {
		const name = claimName("additional_properties", new Set(names), "_value");
		lines.push(
			`    #[serde(flatten)]\n    pub ${name}: ${renderType({ kind: "map", of: additional })},\n`,
		);
	}
	return lines.length === 0 ? "" : `\n${lines.join("")}`;
}

function renderField(
	owner: Declaration,
	{ name, doc, type, optional }: Field,
	field: string,
): string {
	const attributes: string[] = [];
	if (field.replace("r#", "") !== name) {
		attributes.push(`rename = ${renderLiteral(name)}`);
	}
	if (optional) {
		attributes.push("default", 'skip_serializing_if = "Option::is_none"');
		if (canBeNull(type)) {
			attributes.push('deserialize_with = "super::runtime::present"');
		}
	} else if (type.kind === "option") {
		// Without this, serde reads an absent field as `null`.
		attributes.push('deserialize_with = "Deserialize::deserialize"');
	}
	const rust = renderType(type, owner);
	return `${renderDoc(doc, 1)}${renderAttribute(attributes)}    pub ${field}: ${optional ? `Option<${rust}>` : rust},\n`;
}

function renderAttribute(parts: string[]): string {
	if (parts.length === 0) return "";
	const line = parts.join(", ");
	if (line.length <= ATTRIBUTE_WIDTH) return `    #[serde(${line})]\n`;
	return `    #[serde(\n${parts.map((part) => `        ${part}`).join(",\n")}\n    )]\n`;
}

/** Whether `null` is a value of the type, and so differs from an absent field. */
function canBeNull(type: TypeRef): boolean {
	return (
		type.kind === "option" ||
		(type.kind === "builtin" && ["()", "serde_json::Value"].includes(type.name))
	);
}

/** Writes a type, and boxes it where `owner` would otherwise hold itself. */
function renderType(type: TypeRef, owner?: Declaration): string {
	switch (type.kind) {
		case "builtin":
			return type.name;
		case "option":
			return `Option<${renderType(type.of, owner)}>`;
		case "list":
			return `Vec<${renderType(type.of)}>`;
		case "map":
			return `BTreeMap<String, ${renderType(type.of)}>`;
		case "declared": {
			const { declaration } = type;
			return owner && holds(declaration, owner)
				? `Box<${declaration.name}>`
				: declaration.name;
		}
	}
}

/** Whether a value of `from` holds a value of `target` without a pointer between. */
function holds(
	from: Declaration,
	target: Declaration,
	seen = new Set<Declaration>(),
): boolean {
	if (from === target) return true;
	if (from.shape.kind !== "struct" || seen.has(from)) return false;
	seen.add(from);
	return from.shape.fields.some(({ type }) => {
		const inner = type.kind === "option" ? type.of : type;
		return inner.kind === "declared" && holds(inner.declaration, target, seen);
	});
}

function renderDoc(doc: string | undefined, depth: number): string {
	if (!doc) return "";
	const indent = "    ".repeat(depth);
	return doc
		.trim()
		.split(/\r?\n/)
		.map((line) => `${`${indent}/// ${line.trim()}`.trimEnd()}\n`)
		.join("");
}

export function renderLiteral(value: Literal): string {
	if (typeof value === "number") return String(value);
	const characters = [...value].map((character) => {
		if (character === '"' || character === "\\") return `\\${character}`;
		return /\p{C}/u.test(character)
			? `\\u{${character.codePointAt(0)?.toString(16)}}`
			: character;
	});
	return `"${characters.join("")}"`;
}
