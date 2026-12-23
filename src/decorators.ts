import type {
	DecoratorContext,
	ModelProperty,
	Operation,
} from "@typespec/compiler";
import { reportDiagnostic, stateKeys } from "./lib.js";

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

/** The compiler keeps the mark with the property, also where a model spreads it. */
function failureCount(_: DecoratorContext, _target: ModelProperty): void {}

export const $decorators = {
	"Kattebak.Rust": { commandName, commandColumns, failureCount },
};
