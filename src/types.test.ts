import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { resolveContract } from "./operations.js";

const tester = createTester(resolvePath(import.meta.dirname, ".."), {
	libraries: ["@typespec/http"],
})
	.importLibraries()
	.using("Http");

async function resolve(code: string) {
	const { program } = await tester.compile(code);
	const { types } = resolveContract(program);
	const names = types.map(({ name }) => name);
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
	for (const type of [
		"decimal",
		"integer",
		"numeric",
		"float",
		"true",
		"9007199254740993",
		"1.00000000000000001",
		"Level",
		"{ v: 1 } | { v: 2.00000000000000001 }",
		"Settings",
		"Labels",
		"Kinds",
		"Kinds | null",
		"Base",
	]) {
		const { codes } = await resolve(`
			@discriminated(#{ envelope: "none" }) union Kinds { a: { kind: "a" }, b: { kind: "b" } }
			@discriminator("kind") model Base { kind: string; }
			enum Level { low: 1.00000000000000001 }
			model Settings { theme: string; ...Record<float64>; }
			model Labels extends Record<string> {}
			model Derived extends Base { kind: "derived"; }
			op read(): { value: ${type}; };
		`);
		assert.deepEqual(
			codes,
			["@kattebak/typespec-rust-emitter/unsupported-type"],
			type,
		);
	}
});

test("a body or a header that isn't JSON or text is refused", async () => {
	for (const answer of [
		`@header contentType: "image/png"; @body image: bytes;`,
		`@header("Retry-After") retryAfter: int32; @body text: string;`,
	]) {
		const { codes } = await resolve(`op read(): { ${answer} };`);
		assert.deepEqual(codes, [
			"@kattebak/typespec-rust-emitter/unsupported-type",
		]);
	}
});

test("a union without one telling field becomes JSON with a warning", async () => {
	for (const union of [
		"string | int32[]",
		"string | 5",
		`{ kind: "a" } | { @encodedName("application/json", "type") kind: "b" }`,
		`{ size: 1; kind: "a" } | { size: 2; kind: "b" }`,
	]) {
		const { codes } = await resolve(`op read(): { either: ${union}; };`);
		assert.deepEqual(codes, ["@kattebak/typespec-rust-emitter/untagged-union"]);
	}
});
