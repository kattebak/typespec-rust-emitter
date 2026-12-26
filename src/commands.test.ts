import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { resolveCommands } from "./commands.js";
import { resolveContract } from "./operations.js";
import { renderCommands } from "./render-commands.js";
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
	const contract = resolveContract(program);
	const commands = resolveCommands(program, contract, "x-scope");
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

test("a value that says it failed is found in a field and in what tells variants apart", async () => {
	const { commands, codes } = await resolve(`
		model Tested { @failsWhen(false) read: boolean; @failsWhen(false) send?: boolean; }
		model Passed { state: "Passed"; }
		model Failed { @failsWhen("Failed") state: "Failed"; fix: string; }
		/** x */ @route("/a") @post op check(): Tested;
		/** x */ @route("/b") @post op weigh(): Passed | Failed;
		/** x */ @route("/c") @post op rate(): { @failsWhen("Low", "None") level: "High" | "Low" | "None"; @failsWhen(2) code: int32; };
		enum Health { Fit, Ill: "ill" }
		/** x */ @route("/d") op ask(): { @failsWhen(Health.Ill) health: Health; };
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands.map(({ operation, failures }) => [
			operation.id,
			failures.map(({ name, values }) => [name, ...values]),
		]),
		[
			[
				"check",
				[
					["read", "false"],
					["send", "false"],
				],
			],
			["weigh", [["state", '"Failed"']]],
			[
				"rate",
				[
					["level", '"Low"', '"None"'],
					["code", "2"],
				],
			],
			["ask", [["health", '"ill"']]],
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
			'/** x */ @post op check(): { @failsWhen("false") works: boolean; };',
			"invalid-fails-when",
		],
		[
			"/** x */ @post op check(): { @failsWhen(null) state: string | null; };",
			"invalid-argument",
		],
		[
			"/** x */ @post op check(): { @failsWhen(#[1]) codes: int32[]; };",
			"invalid-argument",
		],
		[
			'/** x */ @post op check(): { @failsWhen("Faild") state: "Passed" | "Failed"; };',
			"invalid-fails-when",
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
		@notCommand("g") interface Base<T> { /** x */ @route("/g") readG(): T; }
		interface G extends Base<string> {}
		}
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands.map(({ operation }) => operation.http.path),
		["/f"],
	);
	assert.equal(resolveContract(program).operations.length, 6);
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

test("only a field with the mark needs a person, and its help says so", async () => {
	const effects = async (code: string) => {
		const { commands, codes } = await resolve(`/** x */ ${code}`);
		assert.deepEqual(codes, [], code);
		const text = renderCommands(commands);
		const notes = text.match(/Unless this is .*(?=",)/g) ?? [];
		return [/effect: Effect::(.*),/.exec(text)?.[1], ...notes];
	};
	const note = (values: string) =>
		`Unless this ${values}, a person has to confirm it in a terminal, and --yes doesn't count.`;
	for (const [code, ...expected] of [
		[
			"@delete op drop(@query @harmlessWhen(false) forGood?: boolean = false): void;",
			"Destroy",
		],
		[
			"@delete op drop(@query @needsPerson @harmlessWhen(false) forGood?: boolean = false, @query @harmlessWhen(0) force?: int32): void;",
			'DestroyByPerson(&["for-good"])',
			note("is false"),
		],
		[
			"@toolEffect(ToolEffect.Change) @post op drop(@body input: { @harmlessWhen(0, 1) @needsPerson level: int32 }): void;",
			'DestroyByPerson(&["level"])',
			note("is given as 0 or 1"),
		],
		// Without the field, a patch leaves what the server has, and that can do harm.
		[
			"@patch(#{ implicitOptionality: true }) op drop(@body input: { @harmlessWhen(false) @needsPerson forGood?: boolean = false }): void;",
			'DestroyByPerson(&["for-good"])',
			note("is given as false"),
		],
	]) {
		assert.deepEqual(await effects(code), expected, code);
	}
});

test("a field that needs a person is refused when no value is harmless", async () => {
	for (const field of [
		"@needsPerson forGood: boolean",
		"inner: { @needsPerson forGood: boolean }",
	]) {
		const { codes } = await resolve(
			`/** x */ @post op drop(@body input: { ${field} }): void;`,
		);
		assert.deepEqual(codes, ["misplaced-mark"], field);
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
		"input: { either: [Named] | string }",
		"input: { ...Named; either: [string, { all: Named[] }] | string }",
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
		"{ either: [Counts] | string }",
		"{ either: [string, Timed[]] | string }",
		"{ @encode(string) text: Moment }",
		"{ @statusCode @failureCount status: 201 }",
		'{ @statusCode @unixTime("seconds") status: 201 }',
		'{ @header @failureCount contentType: "application/json"; @body text: string[] }',
		"{ @statusCode _: 201; @body a: Plain } | { @statusCode @failureCount status: 201; @body a: Plain }",
		"{ @harmlessWhen(false) permanent: boolean }",
		"{ result: Tested }",
		"{ @body all: Tested[] }",
		'{ @body one: { kind: "a", ...Tested } | { kind: "b" } }',
		'{ @body one: { kind: "a", inner: Tested } | { kind: "b" } }',
	]) {
		const { codes } = await resolve(`
			model Counts { @failureCount failed: int32; }
			model Tested { @failsWhen(false) works: boolean; }
			model Timed { @unixTime("seconds") at: int64; }
			@unixTime("seconds") scalar Moment extends int64;
			model Plain { a: string; }
			alias Answer = ${answer};
			/** x */ @post op move(): ${answer.startsWith("Counts") ? "{ result: Answer }" : "Answer"};
		`);
		assert.deepEqual(codes, ["misplaced-mark"], answer);
	}
});

test("a mark that is about something else isn't lost", async () => {
	for (const code of [
		// A refusal ends with 1 whatever it counts, and an encoding is no mark.
		`@error model Refused { @statusCode _: 409; inner: Counts; }
		/** x */ @post op move(): { either: { @encode("unixTimestamp", int64) at: utcDateTime } | string } | Refused;`,
		// Only one of the request and the answer is what the mark is about.
		"/** x */ @post op save(@body input: Named): { result: Named } | { @statusCode _: 202; ...Named };",
		"/** x */ @post op save(@body input: { ...Counts }): Counts;",
		// A person types this time, and sees none.
		'/** x */ @post op save(@body input: { either: { @unixTime("seconds") at: int64 } | string }): void;',
		// No command reaches these.
		'/** x */ @notCommand("a") @post op save(@body input: Named[]): { inner: Counts }; /** x */ @route("/b") op read(): Named;',
		"model Unused { inner: Named[]; counts: Counts[]; } /** x */ op read(): void;",
		`model Draft { @visibility(Lifecycle.Create) @harmlessWhen(false) send?: boolean = false; text: string; }
		/** x */ @post op create(@body draft: Draft): Draft; /** x */ @patch(#{ implicitOptionality: true }) op update(@body drafts: Draft[]): void;`,
		// The field that replaces the one of the base has the mark too.
		`model Heir extends Named { @harmlessWhen(false) permanent: boolean; }
		model Total extends Counts { @failureCount failed: int32; }
		/** x */ @post op drop(@body input: Heir): Total;`,
		// The nearest mark counts.
		`@unixTime("seconds") scalar Moment extends int64;
		/** x */ op read(): { @unixTime("milliseconds") at: Moment };`,
	]) {
		const { codes } = await resolve(`
			model Named { @harmlessWhen(false) permanent?: boolean = false; }
			model Counts { @failureCount failed: int32; }
			${code}
		`);
		assert.deepEqual(codes, [], code);
	}
});

test("a mark that no command uses in its own place is refused", async () => {
	for (const code of [
		"/** x */ @post op move(@body input: { @failureCount failed: int32 }): void;",
		"/** x */ @post op move(@bodyRoot input: { @bodyIgnore @harmlessWhen(1) level?: int32; a: string }): void;",
		`model Report { @failureCount failed: int32; }
		/** x */ @post op move(): Report; /** x */ @route("/b") @post op check(): { reports: Report[] };`,
		// A refusal has the same mark, and only there it doesn't matter.
		"/** x */ @post op move(): { @statusCode @failureCount status: 200 | 409; message: string };",
		`model Failed { @header @failureCount failed: string; }
		@error model Refused { @statusCode _: 409; ...Failed; }
		/** x */ @post op move(): { ...Failed; message: string } | Refused;`,
		// The field that replaces the one of the base has no mark, so nothing would ask.
		`model Named { @harmlessWhen(false) permanent?: boolean = false; }
		model Heir extends Named { permanent: boolean; }
		/** x */ @toolEffect(ToolEffect.Change) @post op drop(@body input: Heir): void;`,
	]) {
		const { codes } = await resolve(code);
		assert.deepEqual(codes, ["misplaced-mark"], code);
	}
});

test("only a list that can be empty and is told apart from no list can be emptied", async () => {
	const { commands, codes } = await resolve(`
		model Draft {
			to?: string[];
			emptyTo?: string;
			cc: string[];
			@minItems(0) bcc?: string[] | null;
			@minItems(1) ids?: string[];
			/** Who comes. */ guests?: { name: string }[];
		}
		/** x */ @patch(#{ implicitOptionality: true }) op update(@query tags?: string[], @body draft: Draft): void;
		/** x */ @route("/new") @post op create(@body draft: Draft): void;
		/** x */ @route("/all") @post op replace(@body names: string[]): void;
	`);
	assert.deepEqual(codes, []);
	const found = commands.map((command) =>
		command.arguments.flatMap(({ emptiedBy }) =>
			emptiedBy ? [[emptiedBy.name, emptiedBy.doc]] : [],
		),
	);
	const [create, update, all] = ["create", "update", "replace"].map(
		(id) => found[commands.findIndex(({ operation }) => operation.id === id)],
	);
	const patched = (name: string) =>
		`Send an empty list. Without this and --${name}, the server keeps what it has`;
	const created = (name: string) =>
		`Send an empty list. Without this and --${name}, no list is sent`;
	// The argument that the contract has keeps its name.
	assert.deepEqual(update, [
		["empty-to-value", patched("to")],
		["empty-cc", patched("cc")],
		["empty-bcc", patched("bcc")],
	]);
	assert.deepEqual(create, [
		["empty-to-value", created("to")],
		["empty-cc", "Send an empty list"],
		["empty-bcc", created("bcc")],
	]);
	assert.deepEqual(all, [["empty-body", "Send an empty list"]]);
	const guests = commands
		.find(({ operation }) => operation.id === "update")
		?.arguments.find(({ name }) => name === "guests");
	assert.equal(
		guests?.doc,
		"Who comes.\n\n[] sends an empty list. Without this, the server keeps what it has.",
	);
});

test("a patch or a put never sends a default that nobody asked for", async () => {
	const { commands, codes } = await resolve(`
		model Party { title: string = "x"; tags: string[] = #[]; guests: { name: string }[] = #[]; }
		/** x */ @patch(#{ implicitOptionality: false }) op update(@body party: Party): void;
		/** x */ @put op replace(@body party: Party): void;
		/** x */ @route("/new") @post op create(@body party: Party): void;
	`);
	assert.deepEqual(codes, []);
	const required = [undefined, true];
	assert.deepEqual(
		Object.fromEntries(
			commands.map(({ operation, arguments: all }) => [
				operation.id,
				all.map(({ fallback, isRequired }) => [fallback, isRequired]),
			]),
		),
		{
			create: [["x", false], required, ["[]", false]],
			replace: [required, required, required],
			update: [required, required, required],
		},
	);
});

test("a doc loses the indentation that its lines share, unless it starts with a list", async () => {
	const { commands, codes } = await resolve(`
		@service namespace Inner {
			/**
				Moves
				it.

				Then stops:

				- the first
				  - inner

				    code
			*/
			@summary("Move") @route("/a") @post op moveIt(): void;
			@doc("""
				- the first
				  - inner
				""")
			@route("/b") @post op list(): void;
		}
	`);
	assert.deepEqual(codes, []);
	assert.deepEqual(
		commands.map(({ doc }) => doc),
		[
			"Move\n\nMoves\nit.\n\nThen stops:\n\n- the first\n  - inner\n\n    code",
			"- the first\n  - inner",
		],
	);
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
		/** x */ @route("/copy") op copy(): Read<Times>;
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
