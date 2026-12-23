import type { UnixTime } from "./lib.js";
import type { Operation } from "./operations.js";
import { renderLiteral } from "./render.js";
import type { Declaration, TypeRef } from "./types.js";

/**
 * Where the answers of an operation have times, each with the statuses of its answer. The
 * types with times are in a module of their own, because a type can hold itself.
 */
export function renderTimes({ answers }: Operation): string {
	const forms = answers.flatMap(({ body, range, isRefusal }) =>
		body && !isRefusal && holdsTime(body)
			? [`((${range.start}, ${range.end}), ${renderPlace(body)})`]
			: [],
	);
	return `&[${forms.join(", ")}]`;
}

export function renderTimesModule(operations: Operation[]): string {
	const found = new Set<Declaration>();
	for (const { body, isRefusal } of operations.flatMap((own) => own.answers)) {
		if (body && !isRefusal) collect(body, found);
	}
	const statics = [...found]
		.sort((a, b) => (a.name < b.name ? -1 : 1))
		.map(
			(own) =>
				`    pub static ${own.name}: Times = ${renderDeclaration(own)};\n`,
		);
	if (statics.length === 0) return "";
	return `
/// The types of the contract that have a time in them.
#[allow(non_upper_case_globals)]
mod times {
    use super::{Times, times};

${statics.join("")}}
`;
}

function collect(type: TypeRef, found: Set<Declaration>): void {
	if (!holdsTime(type) || type.kind === "builtin") return;
	if (type.kind !== "declared") {
		collect(type.of, found);
	} else if (!type.time && !found.has(type.declaration)) {
		found.add(type.declaration);
		for (const inner of insideOf(type.declaration)) collect(inner, found);
	}
}

function holdsTime(type: TypeRef, seen = new Set<Declaration>()): boolean {
	if (type.kind === "builtin") return type.time !== undefined;
	if (type.kind !== "declared") return holdsTime(type.of, seen);
	const { declaration, time } = type;
	if (time || seen.has(declaration)) return time !== undefined;
	seen.add(declaration);
	return insideOf(declaration).some((inner) => holdsTime(inner, seen));
}

function insideOf({ shape }: Declaration): TypeRef[] {
	if (shape.kind === "struct") return shape.fields.map(({ type }) => type);
	return shape.kind === "union" ? shape.variants.map(({ type }) => type) : [];
}

function renderPlace(type: TypeRef): string {
	switch (type.kind) {
		case "option":
			return renderPlace(type.of);
		case "list":
		case "map":
			return `&Times::Each(${renderPlace(type.of)})`;
		default:
			if (type.time) return `&${renderTime(type.time)}`;
			if (type.kind === "declared") return `&times::${type.declaration.name}`;
			throw new Error(`${type.name} has no time`);
	}
}

function renderTime({ unit, zero }: UnixTime): string {
	const variant = unit === "seconds" ? "Seconds" : "Milliseconds";
	const word = zero === undefined ? "None" : `Some(${renderLiteral(zero)})`;
	return `Times::${variant}(${word})`;
}

function renderDeclaration({ name, shape }: Declaration): string {
	if (shape.kind === "union") {
		const variants = shape.variants
			.filter(({ type }) => holdsTime(type))
			.map(({ tags, type }) => {
				const texts = tags.map((tag) => renderLiteral(JSON.stringify(tag)));
				return `(&[${texts.join(", ")}], ${renderPlace(type)})`;
			});
		return `Times::Variants(${renderLiteral(shape.tag)}, &[${variants.join(", ")}])`;
	}
	if (shape.kind !== "struct") throw new Error(`${name} has no time`);
	const fields = shape.fields
		.filter(({ type }) => holdsTime(type))
		.map(({ name, type }) => `(${renderLiteral(name)}, ${renderPlace(type)})`);
	return `Times::Fields(&[${fields.join(", ")}])`;
}
