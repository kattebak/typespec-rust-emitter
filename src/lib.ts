import { createTypeSpecLibrary, paramMessage } from "@typespec/compiler";

export const $lib = createTypeSpecLibrary({
	name: "@kattebak/typespec-rust-emitter",
	diagnostics: {
		"duplicate-type-name": {
			severity: "error",
			messages: {
				default: paramMessage`Two types are both named "${"name"}" in Rust. Give one of them a @friendlyName.`,
			},
		},
		"unsupported-type": {
			severity: "error",
			messages: {
				default: paramMessage`${"type"} has no Rust type yet.`,
			},
		},
		"untagged-union": {
			severity: "warning",
			messages: {
				default: paramMessage`The variants of "${"name"}" don't differ in the value of exactly one shared property, so it becomes a serde_json::Value.`,
			},
		},
	},
	emitter: {
		options: {
			type: "object",
			additionalProperties: false,
			properties: {},
			required: [],
		},
	},
});

export const { reportDiagnostic } = $lib;
