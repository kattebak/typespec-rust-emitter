import type { Command } from "./commands.js";
import type { Answer, Operation } from "./operations.js";
import {
	renderDeclaration,
	renderLiteral,
	renderType,
	sizeOf,
} from "./render.js";
import type { Declaration, TypeRef } from "./types.js";

/** The most bytes a variant can take before Clippy wants it in a box. */
const LARGEST_VARIANT = 200;

/** Writes a struct for each operation, which is what a client sends. */
export function renderClient(
	operations: Operation[],
	commands: Command[],
): string {
	const names = new Map(commands.map((own) => [own.operation, own.name]));
	const imports = [
		"use super::{http, types};",
		"use serde::{Deserialize, Serialize};",
		"use std::collections::BTreeMap;",
	];
	const body = operations
		.map((own) => renderOperation(own, names.get(own) ?? own.id))
		.join("\n");
	return `${imports.join("\n")}\n\n${body}`;
}

function renderOperation(operation: Operation, name: string): string {
	const { id, http, request, parameters, body } = operation;
	const answers = operation.answers.filter(({ isRefusal }) => !isRefusal);
	const refusals = operation.answers.filter(({ isRefusal }) => isRefusal);
	const [answer] = answers;
	const isOne = answers.length < 2;
	const answerName = `${request.name}Answer`;
	const refusalName = `${request.name}Refusal`;
	const single = answer?.type ? renderType(qualify(answer.type)) : "()";
	return `${renderDeclaration(qualifyFields(request))}
${isOne ? "" : `${renderAnswers(answerName, answers)}\n`}${renderAnswers(refusalName, refusals)}
impl http::Operation for ${request.name} {
    const CALL: http::Call = http::Call {
        operation: ${renderLiteral(id)},
        name: ${renderLiteral(name)},
        method: ${renderLiteral(http.verb.toUpperCase())},
        path: ${renderLiteral(http.path)},
        parameters: &[${parameters
					.map(
						({ field, name, place }) =>
							`\n            http::Parameter {\n                field: ${renderLiteral(field)},\n                name: ${renderLiteral(name)},\n                place: http::Place::${place},\n            },`,
					)
					.join("")}${parameters.length > 0 ? "\n        " : ""}],
        is_read: ${operation.effect === "Read"},
        body: ${body ? `Some((${renderLiteral(body.field)}, ${renderLiteral(body.contentType)}))` : "None"},
        answers: &[
${operation.answers.map(renderForm).join("")}        ],
    };
    type Answer = ${isOne ? single : answerName};
    type Refusal = ${refusalName};

    fn answer(${isOne && !answer?.type ? "_" : "reply"}: &http::Reply) -> serde_json::Result<Self::Answer> {
        ${isOne ? (answer?.type ? renderRead(answer) : "Ok(())") : renderMatch(answerName, answers)}
    }

    fn refusal(reply: &http::Reply) -> serde_json::Result<Self::Refusal> {
        ${renderMatch(refusalName, refusals)}
    }
}
`;
}

function renderForm({ range, contentTypes }: Answer): string {
	const types = contentTypes.map(renderLiteral).join(", ");
	return `            http::Form { statuses: (${range.start}, ${range.end}), content_types: &[${types}] },\n`;
}

/** An enum with a variant for each status. */
function renderAnswers(name: string, answers: Answer[]): string {
	const variants = answers.map(({ name, type }) =>
		type ? `    ${name}(${renderVariant(type)}),\n` : `    ${name},\n`,
	);
	return `#[derive(Debug, Clone, PartialEq)]
pub enum ${name} {
${variants.join("")}    /// The text of an answer the contract doesn't have.
    Unknown(String),
}
`;
}

function renderVariant(type: TypeRef): string {
	const rust = renderType(qualify(type));
	return sizeOf(type) > LARGEST_VARIANT ? `Box<${rust}>` : rust;
}

function renderMatch(name: string, answers: Answer[]): string {
	const arms = answers.map((answer) => {
		const value = answer.type ? `(${renderRead(answer)}?)` : "";
		return `            ${answer.statuses} => ${name}::${answer.name}${value},\n`;
	});
	const unknown = `${name}::Unknown(reply.text.clone())`;
	if (arms.length === 0) return `Ok(${unknown})`;
	if (!answers.some(({ statuses }) => statuses === "_")) {
		arms.push(`            _ => ${unknown},\n`);
	}
	return `Ok(match reply.status {\n${arms.join("")}        })`;
}

function renderRead({ parts }: Answer): string {
	if (!parts) return "reply.json()";
	const headers = parts.headers.map(renderLiteral).join(", ");
	return `reply.parts(&[${headers}], ${parts.isText})`;
}

/** Operations and types can have the same name, so types keep their module. */
function qualify(type: TypeRef): TypeRef {
	switch (type.kind) {
		case "builtin":
			return type;
		case "declared":
			return { kind: "builtin", name: `types::${type.declaration.name}` };
		default:
			return { ...type, of: qualify(type.of) };
	}
}

function qualifyFields(request: Declaration): Declaration {
	const { shape } = request;
	if (shape.kind !== "struct") return request;
	const fields = shape.fields.map((field) => ({
		...field,
		type: qualify(field.type),
	}));
	return { ...request, shape: { ...shape, fields } };
}
