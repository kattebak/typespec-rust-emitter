import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { resolveTypes } from "./types.js";

const tester = createTester(resolvePath(import.meta.dirname, ".."), {
	libraries: ["@typespec/http"],
})
	.importLibraries()
	.using("Http");

async function resolve(code: string) {
	const { program } = await tester.compile(code);
	const names = resolveTypes(program).map(({ name }) => name);
	return { names, codes: program.diagnostics.map(({ code }) => code) };
}

test("a type is named by its use only when its payload differs between uses", async () => {
	const { names } = await resolve(`
		model Label { @visibility(Lifecycle.Read) id: string; name: string; }
		model Input { @visibility(Lifecycle.Create) secret: string; }
		@get op read(): Label;
		@post op create(@body label: Label): void;
		@route("/input") @post op send(@body input: Input): void;
	`);
	assert.deepEqual(names, ["Input", "Label", "LabelCreate"]);
});

test("a literal is named after the field that holds it", async () => {
	const { names } = await resolve(`
		model A { state: "Failed"; }
		model B { state: "Failed"; }
		op read(): { a: A; b: B; };
	`);
	assert.deepEqual(names, ["A", "AState", "B", "BState", "ReadResponse"]);
});

test("two types with one Rust name are refused", async () => {
	const { codes } = await resolve(`
		namespace One { model Label { a: string; } }
		namespace Two { model Label { b: string; } }
		op read(): { one: One.Label; two: Two.Label; };
	`);
	assert.deepEqual(codes, [
		"@kattebak/typespec-rust-emitter/duplicate-type-name",
	]);
});

test("a type without a faithful Rust type is refused", async () => {
	const { codes } = await resolve(`op read(): { price: decimal; };`);
	assert.deepEqual(codes, ["@kattebak/typespec-rust-emitter/unsupported-type"]);
});

test("a union without a telling field becomes JSON with a warning", async () => {
	for (const union of ["string | int32[]", "string | 5"]) {
		const { codes } = await resolve(`op read(): { either: ${union}; };`);
		assert.deepEqual(codes, ["@kattebak/typespec-rust-emitter/untagged-union"]);
	}
});
