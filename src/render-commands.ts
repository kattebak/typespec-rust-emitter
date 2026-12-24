import type { Argument, Command, Kind, Range } from "./commands.js";
import { joinLines } from "./help.js";
import { toHead } from "./names.js";
import { renderLiteral } from "./render.js";
import { renderTimes, renderTimesModule } from "./render-times.js";

/** Writes the table that the command line is built from. */
export function renderCommands(commands: Command[]): string {
	const times = renderTimesModule(commands.map(({ operation }) => operation));
	return `use super::cli::{Argument, Choice, Command, Effect, Failures, Kind, Place, Times};
use super::{client, http};

pub static COMMANDS: &[Command] = &[
${commands.map(renderCommand).join("")}];
${times}`;
}

function renderStruct(
	name: string,
	fields: Record<string, string>,
	depth: number,
): string {
	const indent = "    ".repeat(depth);
	const lines = Object.entries(fields).map(
		([key, value]) => `${indent}    ${key}: ${value},\n`,
	);
	return `${indent}${name} {\n${lines.join("")}${indent}},\n`;
}

function renderCommand(command: Command): string {
	const { page } = command;
	const operation = `client::${command.operation.request.name}`;
	const list = command.arguments.map(renderArgument).join("");
	const asked = command.arguments.filter(({ needsPerson }) => needsPerson);
	const effect =
		asked.length > 0
			? `DestroyByPerson(${renderList(asked.map(({ name }) => name))})`
			: command.operation.effect;
	return renderStruct(
		"Command",
		{
			name: renderList(command.name.split(" ")),
			help: renderHelp(command.doc),
			call: `&<${operation} as http::Operation>::CALL`,
			check: `http::check::<${operation}>`,
			read: `http::read_any::<${operation}>`,
			effect: `Effect::${effect}`,
			permissions: renderList(command.permissions),
			arguments: list === "" ? "&[]" : `&[\n${list}        ]`,
			page: page
				? `Some((${renderLiteral(page.parameter)}, ${renderLiteral(page.field)}))`
				: "None",
			is_list: String(command.items !== undefined),
			items: renderOption(command.items?.field),
			columns: renderList(command.columns),
			heads: renderList(command.columns.map(toHead)),
			failures: `&[${command.failures
				.map(
					({ range, name, isBody, values }) =>
						`Failures { statuses: (${range.start}, ${range.end}), name: ${renderLiteral(name)}, is_body: ${isBody}, values: ${renderList(values)} }`,
				)
				.join(", ")}]`,
			times: renderTimes(command.operation),
		},
		1,
	);
}

function renderArgument(argument: Argument): string {
	const { items, isRequired, harmless } = argument;
	return renderStruct(
		"Argument",
		{
			name: renderLiteral(argument.name),
			field: renderOption(argument.field),
			place: `Place::${argument.place}`,
			help: renderHelp(argument.doc),
			kind: renderKind(argument.kind),
			is_required: String(isRequired),
			items: items
				? `Some((${renderRange(items, "0", "usize::MAX")}))`
				: "None",
			fallback: renderOption(argument.fallback),
			cleared_by: renderOption(argument.clearedBy),
			emptied_by: argument.emptiedBy
				? `Some((${renderLiteral(argument.emptiedBy.name)}, ${renderLiteral(argument.emptiedBy.doc)}))`
				: "None",
			harmless: harmless
				? `Some((${renderList(harmless.values)}, ${harmless.isWhenAbsent}))`
				: "None",
		},
		3,
	);
}

function renderKind(kind: Kind): string {
	switch (kind.kind) {
		case "Text":
			return `Kind::Text(${renderRange(kind, "0", "usize::MAX")})`;
		case "Integer":
			return `Kind::Integer(${renderRange(kind, "i128::MIN", "i128::MAX")})`;
		case "Float":
			return `Kind::Float(${renderRange(kind, "f64::NEG_INFINITY", "f64::INFINITY", "f64")})`;
		case "Choice": {
			const choices = kind.members.map(
				({ value, doc }) =>
					`                    Choice(${renderLiteral(value)}, ${renderHelp(doc)}),\n`,
			);
			return `Kind::Choice(&[\n${choices.join("")}                ])`;
		}
		default:
			return `Kind::${kind.kind}`;
	}
}

function renderRange(
	{ min, max }: Range,
	lowest: string,
	highest: string,
	suffix = "",
): string {
	const low = min === undefined ? lowest : `${min}${suffix}`;
	return `${low}, ${max === undefined ? highest : `${max}${suffix}`}`;
}

function renderHelp(doc = ""): string {
	return renderLiteral(joinLines(doc));
}

function renderOption(value: string | undefined): string {
	return value === undefined ? "None" : `Some(${renderLiteral(value)})`;
}

function renderList(values: string[]): string {
	return `&[${values.map(renderLiteral).join(", ")}]`;
}
