import "@kattebak/typespec-rust-emitter";
import "@typespec/http";

using Kattebak.Rust;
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

  @encodedName("application/json", "gray")
  Grey: "grey",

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
  "\\bar",
  @doc("Longer than the scale.") tooLarge: "50+ cm",
}

model Cat {
  kind: "cat";
  lives: int32;
}

model Dog {
  kind: "dog";
  goodBoy: boolean;
}

@doc("An animal, by `kind`.")
union Animal {
  cat: Cat,
  dog: Dog,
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
  labels: Record<string>;
  option: Option;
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
  @continuationToken next?: string;
  total?: int32;
}

model Tag {
  @path id: string;
  text: string;
}

model Fed {
  fed: int32;
  @failureCount missed: int32;
}

model Queued {
  @statusCode status: 202;
  @failureCount late: int32;
  missed: int32;
}

@error
model Refused {
  @statusCode status: 409;
  code: "name_taken";
  message: string;
}

@route("/pets")
interface Pets {
  @commandColumns("id", "name", "color", "nested")
  @get
  list(
    @query color?: Color,
    @query @continuationToken after?: string,
  ): Page<Pet>;

  @post create(@body pet: Pet): Pet | Refused;
  @post @route("/{id}/name") rename(@path id: PetId, name: string | null): {
    @header("X-Request-Id") requestId?: string;
    @body pet: Pet;
  };
  @get @route("/{id}/story") story(@path id: PetId): {
    @header contentType: "text/plain";
    @body story: string;
  };
  #suppress "@typespec/http/metadata-ignored" "Covers a body that keeps its @path property"
  @put @route("/tag") tag(@body tag: Tag): void;
  @post
  @route("/feed")
  feed(): Fed | Queued;
  @post
  @route("/wake")
  wake(): OkResponse;
}
