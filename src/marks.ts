import {
	ListenerFlow,
	type ModelProperty,
	navigateType,
	type Program,
	type Scalar,
	type Type,
} from "@typespec/compiler";
import {
	type HttpPayloadBody,
	isVisible,
	resolveRequestVisibility,
	Visibility,
} from "@typespec/http";
import type { Command } from "./commands.js";
import { reportDiagnostic } from "./lib.js";
import type { Contract, Operation } from "./operations.js";
import {
	type Field,
	fieldsOf,
	placeOf,
	type TypeRef,
	variantFieldsOf,
} from "./types.js";

/** The marks that decide what a command asks. */
const ASKING = ["@harmlessWhen", "@needsPerson"] as const;
/** The marks that decide whether an answer is a failure. */
const FAILING = ["@failureCount", "@failsWhen"] as const;
const MARKS = [...FAILING, ...ASKING, "@unixTime"] as const;

interface Marked {
	mark: (typeof MARKS)[number];
	name: string;
	place: object;
}

/**
 * Reports every mark that a command can reach in the contract and does nothing with. It
 * compares what the compiler has with what the command uses, so it doesn't have to know how
 * a mark got lost. Only what the contract sends or answers there counts.
 */
export function checkMarks(
	program: Program,
	contract: Contract,
	commands: Command[],
): void {
	// Something else that is wrong can be the reason that a mark isn't used.
	if (program.hasError()) return;
	const all = contract.operations.map((operation) => ({
		sent: marksIn(
			program,
			operation.http.operation.parameters,
			sentIn(program, operation),
		),
		answered: marksIn(
			program,
			operation.http.operation.returnType,
			Visibility.Read,
		),
	}));
	// A model can be in a request and in an answer, and a mark is about only one of them.
	const isAbout = [
		...all.flatMap(({ sent }) => ASKING.flatMap((mark) => only(sent, mark))),
		...all.flatMap(({ answered }) =>
			FAILING.flatMap((mark) => only(answered, mark)),
		),
	];
	const elsewhere = new Set(isAbout.map(({ place }) => place));
	for (const command of commands) {
		const { operation } = command;
		const { sent, answered } = all[contract.operations.indexOf(operation)];
		const asking = new Set([
			...placesOf(
				"@harmlessWhen",
				command.arguments.map(({ source }) => source),
			),
			...placesOf(
				"@needsPerson",
				command.arguments.map((own) =>
					own.needsPerson ? own.source : undefined,
				),
			),
		]);
		const failures = new Set(
			FAILING.flatMap((mark) => [
				...placesOf(
					mark,
					command.failures.map(({ source }) => source),
				),
			]),
		);
		// Before the marks of a refusal count as used, because a success can share one.
		const uncounted = operation.answers.flatMap(({ source, isRefusal }) =>
			isRefusal
				? []
				: FAILING.flatMap((mark) =>
						only(
							marksIn(program, source.type, Visibility.Read),
							mark,
							failures,
						),
					),
		);
		// A refusal ends the command with 1, whatever it counts.
		const refused = operation.answers.flatMap(({ source, isRefusal }) =>
			isRefusal ? marksIn(program, source.type, Visibility.Read) : [],
		);
		for (const { place } of FAILING.flatMap((mark) => only(refused, mark))) {
			failures.add(place);
		}
		const lost = [
			...ASKING.flatMap((mark) => only(sent, mark, asking)),
			...FAILING.flatMap((mark) => only(sent, mark, elsewhere)),
			...uncounted,
			...FAILING.flatMap((mark) => only(answered, mark, failures)),
			...ASKING.flatMap((mark) => only(answered, mark, elsewhere)),
			...only(answered, "@unixTime", contract.times),
			...insideRequest(program, operation),
			...insideAnswers(program, contract, operation),
		];
		const target = operation.http.operation;
		const reported = new Map(
			lost.map((own) => [`${own.mark} ${own.name}`, own]),
		);
		for (const { mark, name } of reported.values()) {
			reportDiagnostic(program, {
				code: "misplaced-mark",
				messageId: mark,
				format: { name, operation: target.name },
				target,
			});
		}
	}
}

/** A field can be used where it is, and be lost where the same field is inside a value. */
function insideRequest(program: Program, operation: Operation): Marked[] {
	const { http, request, body } = operation;
	const fields = [
		...fieldsOf({ kind: "declared", declaration: request }),
		...fieldsOf(body?.type),
	];
	const inside = insideOf(fields, http.parameters.body, body?.type);
	const visibility = sentIn(program, operation);
	return inside.flatMap((type) => {
		const marks = marksIn(program, type, visibility);
		return ASKING.flatMap((mark) => only(marks, mark));
	});
}

function insideAnswers(
	program: Program,
	{ flat }: Contract,
	{ answers }: Operation,
): Marked[] {
	return answers.flatMap(({ source, body, isRefusal }) =>
		source.responses.flatMap(({ body: payload }) => {
			if (!payload) return [];
			const fields = [...fieldsOf(body), ...variantFieldsOf(body)];
			const inside =
				fields.length > 0
					? fields.flatMap(({ source: own }) => (own ? [own.type] : []))
					: [payload.type];
			const failures = inside.flatMap((type) => {
				const marks = marksIn(program, type, Visibility.Read);
				return FAILING.flatMap((mark) => only(marks, mark));
			});
			const whole = payload.property ?? payload.type;
			const times = typesIn(program, whole, Visibility.Read)
				.filter((type) => flat.has(type))
				.flatMap((type) =>
					only(marksIn(program, type, Visibility.Read), "@unixTime"),
				);
			return [...(isRefusal ? [] : failures), ...times];
		}),
	);
}

/** What is in the fields a command knows, or in a body that isn't a struct of fields. */
function insideOf(
	fields: Field[],
	payload: HttpPayloadBody | undefined,
	body: TypeRef | undefined,
): Type[] {
	const types = fields.flatMap(({ source }) => (source ? [source.type] : []));
	return payload && fieldsOf(body).length === 0
		? [...types, payload.type]
		: types;
}

function sentIn(program: Program, { http }: Operation): Visibility {
	return resolveRequestVisibility(program, http.operation, http.verb);
}

/** The marks of one kind, without those in a place that is used. */
function only(
	all: Marked[],
	mark: Marked["mark"],
	used: ReadonlySet<object> = new Set(),
): Marked[] {
	return all.filter((own) => own.mark === mark && !used.has(own.place));
}

/**
 * The places of a mark on these fields, and on the fields of base models that they replace.
 * A field that replaces one with a mark and has none itself uses neither.
 */
function placesOf(
	mark: Marked["mark"],
	sources: (ModelProperty | undefined)[],
): Set<object> {
	const places = new Set<object>();
	for (const source of sources) {
		const own = source && placeOf(source, mark);
		if (!own) continue;
		places.add(own);
		for (let base = source.model?.baseModel; base; base = base.baseModel) {
			const replaced = base.properties.get(source.name);
			const place = replaced && placeOf(replaced, mark);
			if (place) places.add(place);
		}
	}
	return places;
}

function marksIn(
	program: Program,
	root: Type,
	visibility: Visibility,
): Marked[] {
	return typesIn(program, root, visibility).flatMap((type) =>
		type.kind === "ModelProperty" || type.kind === "Scalar"
			? MARKS.flatMap((mark) => {
					const place = placeOf(type, mark);
					return place ? [{ mark, name: type.name, place }] : [];
				})
			: [],
	);
}

/** Every type in a type that can have a mark or lose one. The compiler finds them. */
function typesIn(program: Program, root: Type, visibility: Visibility): Type[] {
	const found: Type[] = [];
	const add = (type: Type) => {
		found.push(type);
	};
	const addTimed = (type: ModelProperty | Scalar) => {
		found.push(type);
		// Its time counts more than one that its type has.
		return placeOf(type, "@unixTime") ? ListenerFlow.NoRecursion : undefined;
	};
	navigateType(
		root,
		{
			model: add,
			union: add,
			scalar: addTimed,
			modelProperty: (property) =>
				isVisible(program, property, visibility)
					? addTimed(property)
					: ListenerFlow.NoRecursion,
		},
		{},
	);
	return found;
}
