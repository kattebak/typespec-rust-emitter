import { createTypeSpecLibrary, paramMessage } from "@typespec/compiler";

export interface EmitterOptions {
	"permission-extension"?: string;
}

/** A number that is a time since 1970, and the word for 0 where that isn't a time. */
export interface UnixTime {
	unit: "seconds" | "milliseconds";
	zero?: string;
}

export const $lib = createTypeSpecLibrary({
	name: "@kattebak/typespec-rust-emitter",
	diagnostics: {
		"duplicate-command-name": {
			severity: "error",
			messages: {
				default: paramMessage`Two operations are both the command "${"name"}". Give one of them a @commandName.`,
			},
		},
		"invalid-command-name": {
			severity: "error",
			messages: {
				default: paramMessage`The command name "${"name"}" has to be lowercase words with one space between them, such as "labels list".`,
			},
		},
		"unknown-command-column": {
			severity: "error",
			messages: {
				default: paramMessage`${"operation"} doesn't answer a list of items with the field "${"column"}".`,
			},
		},
		"invalid-failure-count": {
			severity: "error",
			messages: {
				default: paramMessage`"${"name"}" has a @failureCount, so it has to be a whole number or a list that every answer has.`,
			},
		},
		"invalid-fails-when": {
			severity: "error",
			messages: {
				default: paramMessage`"${"name"}" can't have the value ${"value"} of its @failsWhen, so that would never fail.`,
			},
		},
		"empty-not-command-reason": {
			severity: "error",
			messages: { default: "A @notCommand needs a reason." },
		},
		"misplaced-mark": {
			severity: "error",
			messages: {
				"@harmlessWhen": paramMessage`"${"name"}" has a @harmlessWhen, but the command of ${"operation"} can't find it there. Only a parameter or a field of the body itself can have one.`,
				"@needsPerson": paramMessage`"${"name"}" has a @needsPerson that the command of ${"operation"} can't use. It has to be next to a @harmlessWhen that the command finds.`,
				"@failureCount": paramMessage`"${"name"}" has a @failureCount, but the command of ${"operation"} can't find it there. Only the body of an answer or a field of the body itself can have one.`,
				"@failsWhen": paramMessage`"${"name"}" has a @failsWhen, but the command of ${"operation"} can't find it there. Only a field of the body of an answer can have one, or the field that tells its variants apart.`,
				"@unixTime": paramMessage`"${"name"}" has a @unixTime, but the command of ${"operation"} can't find it there, so a person wouldn't see a date. It can't be in a union that nothing tells apart.`,
			},
		},
		"invalid-unix-time": {
			severity: "error",
			messages: {
				default: paramMessage`"${"name"}" has a @unixTime, so it has to be a number.`,
			},
		},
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
	state: {
		commandName: { description: "The command an operation is" },
		commandColumns: { description: "The columns a command prints" },
		notCommand: { description: "Why an operation isn't a command" },
		unixTime: { description: "The unit of a time that is a number" },
	},
	emitter: {
		options: {
			type: "object",
			additionalProperties: false,
			properties: {
				"permission-extension": { type: "string", nullable: true },
			},
			required: [],
		},
	},
});

export const { reportDiagnostic, stateKeys } = $lib;
