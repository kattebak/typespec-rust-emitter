import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { resolveCommands } from "./commands.js";
import { resolveContract } from "./operations.js";

const tester = createTester(resolvePath(import.meta.dirname, ".."), {
	libraries: [
		"@typespec/http",
		"@typespec/openapi",
		"@typespec/openapi3",
		"@kattebak/typespec-mcp-emitter",
		"@kattebak/typespec-rust-emitter",
	],
})
	.importLibraries()
	.using("Http", "OpenAPI", "Kattebak.Mcp", "Kattebak.Rust");

async function resolve(code: string) {
	const [{ program }] = await tester.compileAndDiagnose(code);
	const { operations } = resolveContract(program);
	const commands = resolveCommands(program, operations, "x-scope");
	const codes = program.diagnostics
		.filter(({ severity }) => severity === "error")
		.map(({ code }) => code.replace("@kattebak/typespec-rust-emitter/", ""));
	return { commands, codes };
}

test("a name comes from the address and the operation", async () => {
	const { commands, codes } = await resolve(`
		/** x */ @route("/a/{id}/labels") op listLabels(@path id: string): void;
		/** x */ @route("/labels/{id}") op getLabel(@path id: string): void;
		/** x */ @route("/messages/report-spam") @post op reportSpam(): void;
		/** x */ @route("/messages/labels") op listMessageLabels(): void;
		/** x */ @route("/trash/empty") @post op emptyTrash(): void;
		/** x */ @route("/") op ping(): void;
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands.map(({ name, operation }) => [name, operation.id]),
		[
			["labels get", "getLabel"],
			["labels list", "listLabels"],
			["message-labels list", "listMessageLabels"],
			["messages report-spam", "reportSpam"],
			["ping", "ping"],
			["trash empty", "emptyTrash"],
		],
	);
});

test("the marks of the contract win", async () => {
	const { commands, codes } = await resolve(`
		model Folder { id: string; path: string; }
		/** x */ @commandName("folders list") @commandColumns("path", "id")
		@extension("x-scope", "mail:read")
		@route("/mailboxes") op listMailboxes(): { folders: Folder[]; };
		/** x */ @toolEffect(ToolEffect.Change) @delete @route("/sync") op disableSync(): void;
		/** x */ @toolEffect(ToolEffect.Destroy) @post @route("/trash") op emptyTrash(): void;
		/** x */ @delete @route("/label") op deleteLabel(): void;
		@notTool("Proves who you are.") namespace Auth { @route("/login") op login(): void; }
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands.map(({ name, effect }) => [name, effect]),
		[
			["folders list", "Read"],
			["label delete", "Destroy"],
			["sync disable", "Change"],
			["trash empty", "Destroy"],
		],
	);
	assert.deepEqual(commands[0].columns, ["path", "id"]);
	assert.equal(commands[0].permission, "mail:read");
});

test("without a mark only a GET or a HEAD runs at once, and only what reads goes on by itself", async () => {
	const { commands, codes } = await resolve(`
		model Page { items: string[]; @continuationToken next?: string; }
		/** x */ @route("/pets") op listPets(@query @continuationToken after?: string): Page;
		/** x */ @route("/pets") @head op checkPets(): void;
		/** x */ @route("/pets") @post op buyPet(): void;
		/** x */ @route("/toys") @post op orderToys(@query @continuationToken after?: string): Page;
		/** x */ @route("/vets") @post @toolEffect(ToolEffect.Read)
		op searchVets(@query @continuationToken after?: string): Page;
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands.map((command) => [
			command.name,
			command.effect,
			command.page?.field,
			command.arguments.map(({ name }) => name),
		]),
		[
			["pets buy", "Destroy", undefined, []],
			["pets check", "Read", undefined, []],
			["pets list", "Read", "next", []],
			["toys order", "Destroy", undefined, ["after"]],
			["vets search", "Read", "next", []],
		],
	);
});

test("a count of failures is found in every answer that has one", async () => {
	const { commands, codes } = await resolve(`
		model Counts { @failureCount failed: int32; }
		model Moved { ...Counts; moved: int32; }
		model Queued { @statusCode _: 202; @failureCount late: int32; }
		/** x */ @post op move(): { @header etag: string; @body moved: Moved; } | Queued;
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands[0].failures.map(({ range, field }) => [range.start, field]),
		[
			[200, "failed"],
			[202, "late"],
		],
	);
});

test("a mark that can't be right stops the build", async () => {
	const list = "op listPets(): { pets: { name: string; }[]; };";
	for (const [code, expected] of [
		[`/** x */ @commandColumns("nmae") ${list}`, "unknown-command-column"],
		[
			`/** x */ @commandColumns("name") op getPet(): { name: string; };`,
			"unknown-command-column",
		],
		[`/** x */ @commandName("Pets  list") ${list}`, "invalid-command-name"],
		[
			`/** x */ @commandName("pets") ${list} /** x */ @commandName("pets") @route("/b") op b(): void;`,
			"duplicate-command-name",
		],
		[
			"/** x */ @post op move(): { @failureCount failed?: int32; };",
			"invalid-failure-count",
		],
		[
			"/** x */ @post op move(): { @failureCount failed: string[]; };",
			"invalid-failure-count",
		],
	]) {
		const { codes } = await resolve(code);
		assert.deepEqual(codes, [expected]);
	}
});

test("a parameter or an answer the client can't send or tell apart is refused", async () => {
	for (const operation of [
		'@route("/{+path}") op read(@path path: string): void;',
		"op read(@query filter: { a: string }): void;",
		"op read(@cookie session: string): void;",
		"op read(): { @body text?: string };",
		"@head op read(): { a: string };",
		"model A { @statusCode _: 200; a: string } model B { @statusCode _: 200; b: string } op read(): A | B;",
	]) {
		const { codes } = await resolve(operation.replace("op ", "/** x */ op "));
		assert.deepEqual(codes, ["unsupported-type"], operation);
	}
});
