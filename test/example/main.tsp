import "@typespec/http";

using TypeSpec.Http;

@service(#{ title: "Pet Store" })
namespace PetStore;

@doc("Identifies a pet.")
scalar PetId extends string;

scalar Cents extends int32;
scalar Weight extends float64;

enum Color {
  Red: "red",
  Blue: "blue",

  @doc("Nobody looked yet.")
  Unknown: "unknown",
}

enum Priority {
  Low: 1,
  High: 10,
}

union Size {
  "small",
  "large",
  @doc("Longer than the scale.") tooLarge: "50+ cm",
}

model Cat {
  kind: "cat";
  lives: int32;
}

model Dog {
  kind: "dog";
  goodBoy: true;
}

@doc("An animal, by `kind`.")
union Animal {
  cat: Cat,
  dog: Dog,
}

@discriminator("shape")
model Shape {
  shape: string;
  label?: string;
}

model Circle extends Shape {
  shape: "circle";
  radius: float32;
}

model Square extends Shape {
  shape: "square";
  side: float32;
}

model RuleV0 {
  version: 0;
}

model RuleV1 {
  version: 1;
  not?: Rule;
  all: Rule[];
}

union Rule {
  v0: RuleV0,
  v1: RuleV1,
}

model Category {
  name: string;
  parent?: Category;
  related: Category[];
  owner: Owner | null;
}

model Owner {
  favourite?: Category;
}

model Labels is Record<string>;

model Settings {
  theme: string;
  ...Record<int32>;
}

@doc("Has the name of a type that Rust brings along.")
model Option {
  value: string;
}

model Pet {
  @visibility(Lifecycle.Read)
  id: PetId;

  @visibility(Lifecycle.Create)
  password: string;

  @doc("""
    What to call it.

    - "Quotes" and \\ are fine.
    """)
  name: string;

  type: Animal;
  self?: string;
  price?: Cents;
  weight: Weight | null;
  nickname?: string | null;
  color: Color;
  priority: Priority;
  size: Size;
  mood: "happy" | "sad" | string;
  onlyWarm: Color.Red;
  category?: Category;
  labels: Labels;
  settings: Settings;
  option: Option;
  shape: Shape;
  rule: Rule;
  extra?: unknown;
  document: Record<unknown>;

  @encode(string)
  followers: int64;

  @encode("unixTimestamp", int32)
  bornAt: utcDateTime;

  @encodedName("application/json", "$ref")
  reference: string;

  nested: {
    `2fa`: boolean;
    level: 1 | 2;
  };

  #suppress "@kattebak/typespec-rust-emitter/untagged-union" "Covers the fallback to JSON"
  either: string | int32[];
}

model Page<T> {
  items: T[];
  next?: string;
}

model Tag {
  @path id: string;
  text: string;
}

@error
model Refused {
  @statusCode status: 409;
  code: "name_taken";
  message: string;
}

@route("/pets")
interface Pets {
  @get list(@query color?: Color): Page<Pet>;
  @post create(@body pet: Pet): Pet | Refused;
  @get @route("/{id}/photo") photo(@path id: PetId): {
    @header contentType: "image/png";
    @body photo: bytes;
  };
  #suppress "@typespec/http/metadata-ignored" "Covers a body that keeps its @path property"
  @put @route("/tag") tag(@body tag: Tag): void;
}
