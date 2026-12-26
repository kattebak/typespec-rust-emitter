import {
	type EnumMember,
	getDiscriminatedUnion,
	getDiscriminator,
	getEncode,
	getFriendlyName,
	getNamespaceFullName,
	getTypeName,
	isArrayModelType,
	isNeverType,
	isNullType,
	type Model,
	type ModelProperty,
	Numeric,
	type Program,
	resolveEncodedName,
	type Scalar,
	type Type,
	type Union,
	type UnionVariant,
} from "@typespec/compiler";
import {
	createMetadataInfo,
	getVisibilitySuffix,
	type HttpOperationResponse,
	type HttpOperationResponseContent,
	type HttpPayloadBody,
	type MetadataInfo,
	Visibility,
} from "@typespec/http";
import { readDoc } from "./help.js";
import { reportDiagnostic, stateKeys, type UnixTime } from "./lib.js";
import { toPascalCase, toTypeName } from "./names.js";

export type TypeRef =
	| { kind: "builtin"; name: string; time?: UnixTime }
	| { kind: "option"; of: TypeRef }
	| { kind: "list"; of: TypeRef }
	| { kind: "map"; of: TypeRef }
	| { kind: "declared"; declaration: Declaration; time?: UnixTime };

export interface Field {
	name: string;
	doc?: string;
	type: TypeRef;
	optional: boolean;
	/** The property of the contract, which also holds the limits of its value. */
	source?: ModelProperty;
}

export type Literal = string | number;

export interface Member {
	name: string;
	doc?: string;
	value: Literal;
}

export interface Variant {
	name: string;
	doc?: string;
	tags: Literal[];
	type: TypeRef;
}

export type Shape =
	| { kind: "newtype"; of: string }
	| {
			kind: "enum";
			of: "string" | "integer";
			members: Member[];
			/** Whether the contract itself allows any other value. */
			isOpen: boolean;
	  }
	| { kind: "union"; tag: string; variants: Variant[] }
	| { kind: "struct"; fields: Field[] };

export interface Declaration {
	/** The Rust name, set once every use of the type is known. */
	name: string;
	doc?: string;
	shape: Shape;
}

/** Where a type without a name of its own is used, which gives it one. */
interface Place {
	owner: string | Declared;
	member: string;
}

interface Declared extends Declaration {
	type: Type;
	visibility: Visibility;
	place: Place;
}

interface FlatVariant {
	name?: string;
	doc?: string;
	type: Type;
}

const SCALARS: Record<string, string> = {
	boolean: "bool",
	bytes: "String",
	duration: "String",
	float32: "f32",
	float64: "f64",
	int8: "i8",
	int16: "i16",
	int32: "i32",
	int64: "i64",
	offsetDateTime: "String",
	plainDate: "String",
	plainTime: "String",
	safeint: "i64",
	string: "String",
	uint8: "u8",
	uint16: "u16",
	uint32: "u32",
	uint64: "u64",
	url: "String",
	utcDateTime: "String",
};

const JSON_VALUE: TypeRef = { kind: "builtin", name: "serde_json::Value" };
const STRING: TypeRef = { kind: "builtin", name: "String" };

function isJson({ contentTypes }: HttpPayloadBody): boolean {
	return contentTypes.every((type) => /[/+]json\b/.test(type));
}

/** The number the contract writes, or NaN when JavaScript can't hold it. */
function exactNumber(number: Numeric): number {
	return number.asNumber() ?? Number.NaN;
}

/** The fields of a struct, and nothing for any other type. */
export function fieldsOf(type: TypeRef | undefined): Field[] {
	const shape = type?.kind === "declared" ? type.declaration.shape : undefined;
	return shape?.kind === "struct" ? shape.fields : [];
}

/** The fields of every variant of a union, and whether each tells the variants apart. */
export function variantFieldsOf(
	type: TypeRef | undefined,
): (Field & { isTag: boolean })[] {
	const shape = type?.kind === "declared" ? type.declaration.shape : undefined;
	if (shape?.kind !== "union") return [];
	return shape.variants.flatMap((variant) =>
		fieldsOf(variant.type).map((field) => ({
			...field,
			isTag: field.name === shape.tag,
		})),
	);
}

/** Whether the compiler has this mark on the property that a field comes from. */
export function hasMark({ source }: Pick<Field, "source">, mark: Mark) {
	return Boolean(source && findMark(source, mark));
}

export type Mark =
	| "@continuationToken"
	| "@failsWhen"
	| "@failureCount"
	| "@harmlessWhen"
	| "@needsPerson"
	| "@pageItems"
	| "@unixTime";

export function findMark(source: ModelProperty | Scalar, mark: Mark) {
	return source.decorators.find(({ definition }) => definition?.name === mark);
}

/** The place of a mark in the contract, which every copy of the property shares. */
export function placeOf(
	source: ModelProperty | Scalar,
	mark: Mark,
): object | undefined {
	const found = findMark(source, mark);
	return found && (found.node ?? source);
}

/** Whether the type is one value that says nothing about a time. */
function isFlat(type: TypeRef): boolean {
	if (type.kind === "option") return isFlat(type.of);
	if (type.kind === "builtin") return !type.time;
	if (type.kind !== "declared" || type.time) return false;
	const { kind } = type.declaration.shape;
	return kind === "enum" || kind === "newtype";
}

/** The Rust type of a plain value, whatever the contract calls it. */
export function baseName(type: TypeRef): string | undefined {
	if (type.kind === "builtin") return type.name;
	if (type.kind !== "declared") return undefined;
	const { shape } = type.declaration;
	if (shape.kind === "newtype") return shape.of;
	if (shape.kind !== "enum") return undefined;
	return shape.of === "string" ? "String" : "i64";
}

export function isNumber(type: TypeRef): boolean {
	return /^[iuf]\d/.test(baseName(type) ?? "");
}

/** What an answer holds. */
export interface Payload {
	/** Absent when the answer is only a status. */
	type?: TypeRef;
	/** Set when the type is a struct of these headers and the body. */
	parts?: { headers: string[]; isText: boolean };
	/** The type of the body alone. */
	body?: TypeRef;
	/** What the body can be. Without any, the answer has no body. */
	contentTypes: string[];
}

/**
 * Turns TypeSpec types into Rust types. A type gets one declaration for each
 * visibility that changes its payload, and the names follow the OpenAPI emitter:
 * `Label` to read, `LabelCreate` to create.
 */
export class TypeResolver {
	readonly #program: Program;
	readonly #metadata: MetadataInfo;
	readonly #declared = new Map<Type, Map<Visibility, Declared>>();
	/** The places with a @unixTime that a Rust type came to know. */
	readonly times = new Set<object>();
	/**
	 * What an answer has as one value without a time, such as a union that became JSON. Of
	 * a mark that is deeper in the contract nothing is left.
	 */
	readonly flat = new Set<Type>();

	constructor(program: Program) {
		this.#program = program;
		this.#metadata = createMetadataInfo(program, {
			canonicalVisibility: Visibility.Read,
		});
	}

	/** An answer that is more than JSON gets a struct of its headers and its body. */
	answer(
		{ type, statusCodes }: HttpOperationResponse,
		{ body, headers = {} }: HttpOperationResponseContent,
		owner: string,
	): Payload {
		const place = { owner, member: "Response" };
		const payload = body && this.body(body, Visibility.Read, place);
		const isText = body !== undefined && !isJson(body);
		if (body?.property?.optional) {
			this.#unsupported(body.property, "An answer that can lack its body");
		}
		const { contentTypes = [] } = body ?? {};
		if (!isText && Object.keys(headers).length === 0) {
			return { type: payload, body: payload, contentTypes };
		}

		const status = typeof statusCodes === "object" ? "Range" : statusCodes;
		const member = `Response${status === "*" ? "Default" : status}`;
		// The answer isn't the payload, which can have the same TypeSpec type.
		const answer = { ...type, name: "" } as Type;
		const parts = this.#declare(
			answer,
			Visibility.Read,
			{ owner, member },
			(declared) => ({
				kind: "struct",
				fields: [
					...Object.entries(headers).map(([name, header]) =>
						this.#header(name, header, declared),
					),
					...(payload
						? [{ name: "body", type: payload, optional: false }]
						: []),
				],
			}),
		);
		return {
			type: parts,
			parts: { headers: Object.keys(headers), isText },
			body: payload,
			contentTypes,
		};
	}

	#header(name: string, header: ModelProperty, owner: Declared): Field {
		if (!this.#isText(header.type)) {
			this.#unsupported(header, `The header ${name}, which isn't a string,`);
		}
		return {
			name,
			doc: readDoc(this.#program, header),
			type: this.property(header, Visibility.Read, { owner, member: name }),
			optional: header.optional,
		};
	}

	body(
		body: HttpPayloadBody | undefined,
		visibility: Visibility,
		place: Place,
	): TypeRef | undefined {
		if (!body) return undefined;
		const isText =
			body.contentTypes.every((type) => type.startsWith("text/")) &&
			this.#isText(body.type);
		if (body.bodyKind !== "single" || !(isJson(body) || isText)) {
			return this.#unsupported(
				body.type,
				`A body of ${body.contentTypes.join(" or ")}`,
			);
		}
		// An explicit body holds its @path or @header properties too, like an item.
		const annotated = body.isExplicit && body.containsMetadataAnnotations;
		const form = annotated ? visibility | Visibility.Item : visibility;
		return body.property
			? this.property(body.property, form, place)
			: this.reference(body.type, form, place);
	}

	property(
		property: ModelProperty,
		visibility: Visibility,
		place: Place,
	): TypeRef {
		const encoded = getEncode(this.#program, property);
		const type = encoded?.type ?? property.type;
		const found = this.#timed(
			property,
			this.reference(type, visibility, place),
		);
		return this.#noteFlat(property, visibility, found);
	}

	#noteFlat(source: Type, visibility: Visibility, type: TypeRef): TypeRef {
		if (visibility & Visibility.Read && isFlat(type)) this.flat.add(source);
		return type;
	}

	/** Gives the numbers in a type the time that the property or the scalar says they are. */
	#timed(source: ModelProperty | Scalar, type: TypeRef): TypeRef {
		const time = this.#time(source);
		if (!time) return type;
		if (type.kind === "builtin" || type.kind === "declared") {
			if (isNumber(type)) return { ...type, time };
			reportDiagnostic(this.#program, {
				code: "invalid-unix-time",
				format: { name: source.name },
				target: source,
			});
			return type;
		}
		return { ...type, of: this.#timed(source, type.of) };
	}

	#time(source: ModelProperty | Scalar): UnixTime | undefined {
		const mark = this.#program.stateMap(stateKeys.unixTime).get(source);
		if (mark) {
			this.times.add(placeOf(source, "@unixTime") ?? source);
			return mark;
		}
		const encoding = getEncode(this.#program, source)?.encoding;
		if (encoding === "unixTimestamp") return { unit: "seconds" };
		const base = source.kind === "Scalar" ? source.baseScalar : undefined;
		return base && this.#time(base);
	}

	reference(type: Type, visibility: Visibility, place: Place): TypeRef {
		const found = this.#resolve(type, visibility, place);
		return this.#noteFlat(type, visibility, found);
	}

	#resolve(type: Type, visibility: Visibility, place: Place): TypeRef {
		switch (type.kind) {
			case "Scalar":
				return this.#timed(type, this.#scalar(type, place));
			case "Enum":
				return this.#literals([{ type }], type, place);
			case "EnumMember":
			case "String":
			case "Number":
				// The compiler shares one type between equal values, and each place that
				// holds one names its own.
				return this.#literals([{ type }], { ...type, name: "" } as Type, place);
			case "Intrinsic":
				if (type.name === "unknown") return JSON_VALUE;
				if (type.name === "null") return { kind: "builtin", name: "()" };
				break;
			case "Union":
				return this.#union(type, visibility, place);
			case "Model":
				return this.#model(type, visibility, place);
		}
		return this.#unsupported(type);
	}

	declarations(): Declaration[] {
		const all = [...this.#declared.values()].flatMap((forms) => [
			...forms.values(),
		]);
		const taken = new Map<string, Type>();
		for (const declared of all) {
			declared.name = this.#name(declared);
			if (taken.has(declared.name)) {
				reportDiagnostic(this.#program, {
					code: "duplicate-type-name",
					format: { name: declared.name },
					target: declared.type,
				});
			}
			taken.set(declared.name, declared.type);
		}
		return all.sort((a, b) => (a.name < b.name ? -1 : 1));
	}

	#scalar(scalar: Scalar, place: Place): TypeRef {
		const encoded = getEncode(this.#program, scalar);
		if (encoded && encoded.type !== scalar) {
			return this.reference(encoded.type, Visibility.Read, place);
		}
		const isStandard =
			scalar.namespace && getNamespaceFullName(scalar.namespace) === "TypeSpec";
		if (isStandard && scalar.name in SCALARS) {
			return { kind: "builtin", name: SCALARS[scalar.name] };
		}
		const base =
			!isStandard && scalar.baseScalar
				? this.#builtin(scalar.baseScalar, place)
				: undefined;
		if (!base) return this.#unsupported(scalar);
		return this.#declare(scalar, Visibility.Read, place, () => ({
			kind: "newtype",
			of: base,
		}));
	}

	#builtin(scalar: Scalar, place: Place): string | undefined {
		const type = this.#scalar(scalar, place);
		if (type.kind === "builtin") return type.name;
		if (type.kind !== "declared") return undefined;
		const { shape } = type.declaration;
		return shape.kind === "newtype" ? shape.of : undefined;
	}

	/** An open enum: the values the contract names, and room for any other one. */
	#literals(variants: FlatVariant[], type: Type, place: Place): TypeRef {
		const members = variants.flatMap((variant) => this.#members(variant));
		const values = new Map(members.map((member) => [member.value, member]));
		if (values.size === 0) return STRING;
		const isText = members.every(({ value }) => typeof value === "string");
		if (!isText && !members.every(({ value }) => Number.isSafeInteger(value))) {
			return this.#unsupported(type);
		}
		return this.#declare(type, Visibility.Read, place, () => ({
			kind: "enum",
			of: isText ? "string" : "integer",
			members: [...values.values()],
			isOpen: variants.some(({ type }) => type.kind === "Scalar"),
		}));
	}

	#members({ name, doc, type }: FlatVariant): Member[] {
		switch (type.kind) {
			case "Enum":
				return [...type.members.values()].map((member) => ({
					name: member.name,
					doc: readDoc(this.#program, member),
					value: this.#wireValue(member),
				}));
			case "EnumMember":
				return [
					{
						name: name ?? type.name,
						doc: doc ?? readDoc(this.#program, type),
						value: this.#wireValue(type),
					},
				];
			case "String":
				return [{ name: name ?? type.value, doc, value: type.value }];
			case "Number": {
				const value = exactNumber(type.numericValue);
				return [{ name: name ?? String(value), doc, value }];
			}
			default:
				return [];
		}
	}

	#union(union: Union, visibility: Visibility, place: Place): TypeRef {
		const all = this.#flatten(union);
		const variants = all.filter(({ type }) => !isNullType(type));
		const type = this.#variants(union, variants, visibility, place);
		return variants.length < all.length ? { kind: "option", of: type } : type;
	}

	#flatten(union: Union): FlatVariant[] {
		if (getDiscriminatedUnion(this.#program, union)[0]) {
			this.#unsupported(union, `@discriminated ${getTypeName(union)}`);
		}
		return [...union.variants.values()].flatMap((variant: UnionVariant) => {
			if (variant.type.kind === "Union") return this.#flatten(variant.type);
			return {
				name: typeof variant.name === "string" ? variant.name : undefined,
				doc: readDoc(this.#program, variant),
				type: variant.type,
			};
		});
	}

	#variants(
		union: Union,
		variants: FlatVariant[],
		visibility: Visibility,
		place: Place,
	): TypeRef {
		const [first, ...others] = variants;
		if (others.length === 0 && !union.name) {
			return this.reference(first.type, visibility, place);
		}
		const isText = variants.every(({ type }) => this.#isText(type));
		if (isText || variants.every(({ type }) => this.#isInteger(type))) {
			return this.#literals(variants, union, place);
		}
		const tagged = this.#tag(variants, visibility);
		if (tagged) {
			return this.#declare(union, visibility, place, (declared, form) => ({
				kind: "union",
				tag: tagged.tag,
				variants: variants.map(({ name, doc, type }, index) => ({
					name: name ?? (type as Model).name,
					doc,
					tags: tagged.values[index],
					type: this.reference(type, form, {
						owner: declared,
						member: name ?? String(index),
					}),
				})),
			}));
		}
		reportDiagnostic(this.#program, {
			code: "untagged-union",
			format: { name: getTypeName(union) },
			target: union,
		});
		return JSON_VALUE;
	}

	#isText(type: Type): boolean {
		if (type.kind === "Scalar") return this.#isString(type);
		const members = this.#members({ type });
		return (
			members.length > 0 &&
			members.every(({ value }) => typeof value === "string")
		);
	}

	#isInteger(type: Type): boolean {
		const members = this.#members({ type });
		return (
			members.length > 0 &&
			members.every(({ value }) => Number.isSafeInteger(value))
		);
	}

	#isString(scalar: Scalar): boolean {
		return scalar.baseScalar
			? this.#isString(scalar.baseScalar)
			: scalar.name === "string";
	}

	/** The one field that every variant has, with other literal values in each. */
	#tag(
		variants: FlatVariant[],
		visibility: Visibility,
	): { tag: string; values: Literal[][] } | undefined {
		const models = variants.map(({ type }) =>
			type.kind === "Model" && !isArrayModelType(type)
				? this.#properties(type, visibility)
				: [],
		);
		const tags = models[0].flatMap((property) => {
			const tag = this.#wireName(property);
			const values = models.map((properties) => {
				const found = properties.find((own) => this.#wireName(own) === tag);
				return found && !this.#metadata.isOptional(found, visibility)
					? this.#tagValues(found.type)
					: [];
			});
			const flat = values.flat();
			const isDistinct = new Set(flat).size === flat.length;
			const isShared = values.every((own) => own.length > 0);
			return isDistinct && isShared ? [{ tag, values }] : [];
		});
		// With two such fields, a newer variant may have only one of them.
		return tags.length === 1 ? tags[0] : undefined;
	}

	#tagValues(type: Type): Literal[] {
		const variants = type.kind === "Union" ? this.#flatten(type) : [{ type }];
		const members = variants.map((variant) => this.#members(variant));
		return members.some((own) => own.length === 0)
			? []
			: members.flat().map(({ value }) => value);
	}

	#model(model: Model, visibility: Visibility, place: Place): TypeRef {
		const type = this.#metadata.getEffectivePayloadType(model, visibility);
		if (type !== model) return this.reference(type, visibility, place);
		if (isArrayModelType(model)) {
			const items = visibility | Visibility.Item;
			return {
				kind: "list",
				of: this.reference(model.indexer.value, items, place),
			};
		}
		if (model.name === "Record" && model.indexer) {
			return {
				kind: "map",
				of: this.reference(model.indexer.value, visibility, place),
			};
		}
		if (this.#hasIndexer(model)) {
			return this.#unsupported(
				model,
				`${getTypeName(model)}, which has fields of any name,`,
			);
		}
		if (
			getDiscriminator(this.#program, model) &&
			model.derivedModels.length > 0
		) {
			return this.#unsupported(model, `@discriminator ${getTypeName(model)}`);
		}
		return this.#declare(model, visibility, place, (declared, form) =>
			this.#struct(model, form, declared),
		);
	}

	#struct(model: Model, visibility: Visibility, owner: Declared): Shape {
		// The contract names the base model as well, so it gets a type of its own.
		if (model.baseModel?.name) {
			this.reference(model.baseModel, visibility, { owner, member: "Base" });
		}
		return {
			kind: "struct",
			fields: this.#properties(model, visibility).map((property) => ({
				name: this.#wireName(property),
				doc: readDoc(this.#program, property),
				type: this.property(property, visibility, {
					owner,
					member: property.name,
				}),
				optional: this.#metadata.isOptional(property, visibility),
				source: property,
			})),
		};
	}

	#hasIndexer({ indexer, baseModel }: Model): boolean {
		return Boolean(indexer || (baseModel && this.#hasIndexer(baseModel)));
	}

	#properties(model: Model, visibility: Visibility): ModelProperty[] {
		const own = [...model.properties.values()].filter(
			(property) =>
				!isNeverType(property.type) &&
				this.#metadata.isPayloadProperty(property, visibility),
		);
		const inherited = model.baseModel
			? this.#properties(model.baseModel, visibility)
			: [];
		return [
			...inherited.filter(({ name }) => !model.properties.has(name)),
			...own,
		];
	}

	#wireValue(member: EnumMember): Literal {
		const name = this.#wireName(member);
		if (name !== member.name) return name;
		const literal = member.node?.value;
		return literal && "valueAsString" in literal
			? exactNumber(Numeric(literal.valueAsString))
			: (member.value ?? name);
	}

	#wireName(property: ModelProperty | EnumMember): string {
		return resolveEncodedName(this.#program, property, "application/json");
	}

	#declare(
		type: Type,
		visibility: Visibility,
		place: Place,
		shape: (declared: Declared, form: Visibility) => Shape,
	): TypeRef {
		const form = this.#metadata.isTransformed(type, visibility)
			? visibility
			: Visibility.Read;
		const forms = this.#declared.get(type) ?? new Map<Visibility, Declared>();
		this.#declared.set(type, forms);
		const known = forms.get(form);
		if (known) return { kind: "declared", declaration: known };

		const declared: Declared = {
			name: "",
			doc: readDoc(this.#program, type),
			shape: { kind: "struct", fields: [] },
			type,
			visibility: form,
			place,
		};
		// Known before its shape is, because a type can refer to itself.
		forms.set(form, declared);
		declared.shape = shape(declared, form);
		return { kind: "declared", declaration: declared };
	}

	#name({ type, visibility, place }: Declared): string {
		const own = this.#ownName(type);
		if (!own) {
			const { owner, member } = place;
			const prefix =
				typeof owner === "string" ? toPascalCase(owner) : this.#name(owner);
			return prefix + toPascalCase(member);
		}
		const isOnlyForm = this.#declared.get(type)?.size === 1;
		const suffix = isOnlyForm
			? ""
			: getVisibilitySuffix(visibility, Visibility.Read);
		return toTypeName(own + suffix);
	}

	#ownName(type: Type): string {
		const friendly = getFriendlyName(this.#program, type);
		if (friendly) return friendly;
		const name = "name" in type ? String(type.name ?? "") : "";
		const isInstance = name !== "" && "templateMapper" in type;
		const args = isInstance ? (type.templateMapper?.args ?? []) : [];
		return [
			name,
			...args.map((argument) => {
				if (argument.entityKind === "Type") return this.#ownName(argument);
				return "value" in argument ? String(argument.value) : "";
			}),
		].join(" ");
	}

	#unsupported(type: Type, what = getTypeName(type)): TypeRef {
		reportDiagnostic(this.#program, {
			code: "unsupported-type",
			format: { type: what },
			target: type,
		});
		return JSON_VALUE;
	}
}
