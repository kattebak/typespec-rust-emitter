import type {
	DecoratorContext,
	Interface,
	ModelProperty,
	Namespace,
	Operation,
	Scalar,
} from "@typespec/compiler";
import { reportDiagnostic, stateKeys, type UnixTime } from "./lib.js";

function commandName(
	{ program, decoratorTarget }: DecoratorContext,
	target: Operation,
	name: string,
): void {
	if (!/^[a-z0-9]+([ -][a-z0-9]+)*$/.test(name)) {
		reportDiagnostic(program, {
			code: "invalid-command-name",
			format: { name },
			target: decoratorTarget,
		});
	}
	program.stateMap(stateKeys.commandName).set(target, name);
}

function commandColumns(
	{ program }: DecoratorContext,
	target: Operation,
	...columns: string[]
): void {
	program.stateMap(stateKeys.commandColumns).set(target, columns);
}

function notCommand(
	{ program, decoratorTarget }: DecoratorContext,
	target: Operation | Interface | Namespace,
	reason: string,
): void {
	if (reason.trim() === "") {
		reportDiagnostic(program, {
			code: "empty-not-command-reason",
			target: decoratorTarget,
		});
	}
	program.stateMap(stateKeys.notCommand).set(target, reason);
}

function unixTime(
	{ program }: DecoratorContext,
	target: ModelProperty | Scalar,
	unit: UnixTime["unit"],
	zero?: string,
): void {
	program.stateMap(stateKeys.unixTime).set(target, { unit, zero });
}

/** The compiler keeps these marks with the property, also where a model spreads it. */
function harmlessWhen(_: DecoratorContext, _target: ModelProperty): void {}
function needsPerson(_: DecoratorContext, _target: ModelProperty): void {}
function failureCount(_: DecoratorContext, _target: ModelProperty): void {}
function failsWhen(_: DecoratorContext, _target: ModelProperty): void {}

export const $decorators = {
	"Kattebak.Rust": {
		commandName,
		commandColumns,
		notCommand,
		harmlessWhen,
		needsPerson,
		unixTime,
		failureCount,
		failsWhen,
	},
};
