import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { resolveCommands } from "./commands.js";
import { resolveContract } from "./operations.js";
import { renderTimesModule } from "./render-times.js";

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
	return { program, commands, codes };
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
		commands.map(({ name, operation }) => [name, operation.effect]),
		[
			["folders list", "Read"],
			["label delete", "Destroy"],
			["sync disable", "Change"],
			["trash empty", "Destroy"],
		],
	);
	assert.deepEqual(commands[0].columns, ["path", "id"]);
	assert.deepEqual(commands[0].permissions, ["mail:read"]);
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
			command.operation.effect,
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
		model Listed { @statusCode _: 203; @body @failureCount left: string[]; }
		model Counted { @statusCode _: 206; @header contentType: "application/json"; @body @failureCount lost: int32; }
		/** x */ @post op move(): { @header etag: string; @body moved: Moved; } | Queued | Listed | Counted;
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands[0].failures.map(({ range, name, isBody }) => [
			range.start,
			name,
			isBody,
		]),
		[
			[200, "failed", false],
			[202, "late", false],
			[203, "left", true],
			[206, "lost", true],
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
			"/** x */ @post op move(): { @failureCount failed: string; };",
			"invalid-failure-count",
		],
		[
			"/** x */ @post op move(): { @failureCount failed: string[] | null; };",
			"invalid-failure-count",
		],
		[
			"/** x */ @post op move(): { @body @failureCount failed: string[] | null; };",
			"invalid-failure-count",
		],
		[
			"/** x */ @post op move(): { @body @failureCount failed: { a: string }; };",
			"invalid-failure-count",
		],
		[
			'/** x */ op read(): { @body @unixTime("seconds") at: string; };',
			"invalid-unix-time",
		],
		['/** x */ @notCommand(" ") op ping(): void;', "empty-not-command-reason"],
		[
			'/** x */ op read(): { @unixTime("seconds") at: string; };',
			"invalid-unix-time",
		],
		[
			'/** x */ op read(): { @unixTime("seconds") @encode(string) at: int64; };',
			"invalid-unix-time",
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

test("an operation is left out of the commands by itself or by what it is in", async () => {
	const { program, commands, codes } = await resolve(`
		@service namespace Api {
		/** x */ @notCommand("a") @route("/a") op readA(): void;
		@notCommand("b") @route("/b") interface B { /** x */ readB(): void; }
		@notCommand("c") namespace C {
			namespace Inner { @route("/c") interface D { /** x */ readD(): void; } }
			/** x */ @route("/e") op readE(): void;
		}
		/** x */ @route("/f") op readF(): void;
		}
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands.map(({ operation }) => operation.http.path),
		["/f"],
	);
	assert.equal(resolveContract(program).operations.length, 5);
});

test("a permission can be more than one", async () => {
	const { commands } = await resolve(`
		/** x */ @extension("x-scope", "mail:read  mail:send") op reply(): void;
	`);
	assert.deepEqual(commands[0].permissions, ["mail:read", "mail:send"]);
	const listed = await resolve(`
		/** x */ @extension("x-scope", #["mail:read", "mail:send"]) op reply(): void;
	`);
	assert.deepEqual(listed.commands[0].permissions, ["mail:read", "mail:send"]);
});

test("a field makes an operation harmless only with a value the contract names", async () => {
	const harmless = async (code: string) => {
		const { commands, codes } = await resolve(`
			enum Way { Trash: "trash", Erase: "erase" }
			model Named { @harmlessWhen(false) permanent?: boolean = false; }
			${code}
		`);
		assert.deepEqual(codes, [], code);
		const [{ operation, arguments: all }] = commands;
		return [operation.effect, ...all.map((argument) => argument.harmless)];
	};
	const no = ["false"];
	for (const [code, expected] of [
		[
			"@delete op drop(@query @harmlessWhen(false) permanent?: boolean = false): void;",
			{ values: no, isWhenAbsent: true },
		],
		[
			"@delete op drop(@query @harmlessWhen(false) permanent?: boolean): void;",
			{ values: no, isWhenAbsent: false },
		],
		[
			"@delete op drop(@query @harmlessWhen(false) permanent?: boolean = true): void;",
			{ values: no, isWhenAbsent: false },
		],
		[
			"@delete op drop(@query @harmlessWhen(Way.Trash) way?: Way = Way.Trash): void;",
			{ values: ['"trash"'], isWhenAbsent: true },
		],
		[
			"@post op drop(@body input: { ...Named }): void;",
			{ values: no, isWhenAbsent: true },
		],
		// What isn't in a patch stays as it was, and that isn't the default.
		[
			"@patch(#{ implicitOptionality: true }) op drop(@body input: Named): void;",
			{ values: no, isWhenAbsent: false },
		],
		[
			"@patch op drop(@body input: MergePatchUpdate<Named>): void;",
			{ values: no, isWhenAbsent: false },
		],
		// The mark is about harm, so it counts more than one that says there is none.
		[
			"@get op drop(@query @harmlessWhen(false) permanent?: boolean): void;",
			{ values: no, isWhenAbsent: false },
		],
		[
			"@toolEffect(ToolEffect.Change) @post op drop(@body input: Named): void;",
			{ values: no, isWhenAbsent: true },
		],
	] as const) {
		assert.deepEqual(await harmless(`/** x */ ${code}`), ["Destroy", expected]);
	}
});

test("a field that a command can't find when it matters is refused", async () => {
	for (const body of [
		"input: { options: Named }",
		"input: { all: Named[] }",
		"input: Named[]",
		"input: Tree",
		'input: { kind: "a", ...Named } | { kind: "b" }',
		"@harmlessWhen(false) permanent: boolean",
		// These become JSON, which has no marks.
		"input: Named | { a: string }",
		"input: { either: Named | string }",
		"input: { either: (Named | string)[] | null }",
		"input: { either: Record<Named> | string }",
		"input: { either: Tree | string }",
		"input: { either: Heir | string }",
	]) {
		const { codes } = await resolve(`
			model Named { @harmlessWhen(false) permanent?: boolean = false; }
			model Tree { ...Named; inner?: Tree; }
			model Heir extends Named {}
			/** x */ @toolEffect(ToolEffect.Change) @post op drop(@header contentType: "application/json", @body ${body}): void;
		`);
		assert.deepEqual(codes, ["misplaced-mark"], body);
	}
});

test("a count of failures or a time that a command can't find is refused", async () => {
	for (const answer of [
		"{ result: Counts }",
		"{ results: Counts[] }",
		"{ @body all: Counts[] }",
		"{ either: Counts | string }",
		"Counts | { other: string }",
		'{ @body one: { kind: "a", ...Counts } | { kind: "b" } }',
		"{ @header @failureCount failed: string; @body text: string[] }",
		"{ either: Timed | string }",
		"{ either: Moment | string }",
		"{ @body either: Timed | { other: string } }",
	]) {
		const { codes } = await resolve(`
			model Counts { @failureCount failed: int32; }
			model Timed { @unixTime("seconds") at: int64; }
			@unixTime("seconds") scalar Moment extends int64;
			model Result { result: ${answer.startsWith("{") ? "string" : answer}; }
			/** x */ @post op move(): ${answer.startsWith("{") ? answer : "Result"};
		`);
		assert.deepEqual(codes, ["misplaced-mark"], answer);
	}
});

test("a mark in a refusal or an encoded time in a union stays as it was", async () => {
	const { codes } = await resolve(`
		model Counts { @failureCount failed: int32; }
		@error model Refused { @statusCode _: 409; inner: Counts; }
		/** x */ @post op move(): { either: { @encode("unixTimestamp", int64) at: utcDateTime } | string } | Refused;
	`);
	assert.deepEqual(codes, []);
});

test("a number keeps every digit", async () => {
	const { commands, codes } = await resolve(`
		model Input {
			@harmlessWhen(9007199254740993) a?: int64 | null = 9007199254740993;
			@harmlessWhen(null) b?: int64 | null = 9007199254740993;
			@harmlessWhen(9007199254740993) @encode(string) c?: int64 = 9007199254740993;
			@minValue(-9007199254740993) @maxValue(9007199254740993) d: int64 = 9007199254740993;
		}
		/** x */ @post op pay(@body input: Input): void;
	`);
	assert.deepEqual(codes, []);
	const [a, b, c, d] = commands[0].arguments;
	const digits = "9007199254740993";
	assert.deepEqual(a.harmless, { values: [digits], isWhenAbsent: true });
	assert.deepEqual(b.harmless, { values: ["null"], isWhenAbsent: false });
	assert.deepEqual(c.harmless, { values: [`"${digits}"`], isWhenAbsent: true });
	assert.equal(d.fallback, digits);
	assert.ok(d.kind.kind === "Integer");
	assert.equal(`${d.kind.min} ${d.kind.max}`, `-${digits} ${digits}`);

	const nested = await resolve(`
		/** x */ @post op pay(@body input: { a: { b: int64 } = #{ b: 9007199254740993 }; }): void;
	`);
	assert.deepEqual(nested.codes, ["unsupported-type"]);
});

test("a time is found by its mark, its encoding or its scalar", async () => {
	const { commands, codes } = await resolve(`
		@unixTime("milliseconds") scalar Moment extends int64;
		scalar Later extends Moment;
		model Times {
			@unixTime("milliseconds", "never") marked: int64;
			@encode("unixTimestamp", int64) encoded: utcDateTime;
			standard: unixTimestamp32;
			scalars: Later[];
			@unixTime("seconds") other?: Moment | null;
			text: utcDateTime;
			count: int64;
		}
		/** x */ op read(): { ...Times };
		/** x */ @route("/now") op now(): { @header contentType: "application/json"; @body @unixTime("seconds") at: int64 };
	`);
	assert.deepEqual(codes, []);
	const written = renderTimesModule(commands.map(({ operation }) => operation));
	assert.ok(
		written.includes(
			`Times::Fields(&[${[
				'("marked", &Times::Milliseconds(Some("never")))',
				'("encoded", &Times::Seconds(None))',
				'("standard", &Times::Seconds(None))',
				'("scalars", &Times::Each(&Times::Milliseconds(None)))',
				'("other", &Times::Seconds(None))',
			].join(", ")}])`,
		),
		written,
	);
});
