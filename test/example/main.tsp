import "@kattebak/typespec-rust-emitter";
import "@typespec/http";
import "@typespec/openapi";

using Kattebak.Rust;
using TypeSpec.Http;
using TypeSpec.OpenAPI;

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

model Checked {
  @failsWhen(false) canWalk: boolean;
  walkError?: string;
  @failsWhen(false) canSwim?: boolean;
  @failsWhen(0, 1.5) speed?: float64;
}

model Fit {
  state: "Fit";
}

model Ill {
  @failsWhen("Ill") state: "Ill";
  advice: string;
}

union Health {
  fit: Fit,
  ill: Ill,
}

model Queued {
  @statusCode status: 202;
  @failureCount late: int32;
  missed: int32;
}

@unixTime("milliseconds")
scalar Moment extends int64;

model Seen {
  kind: "seen";
  at: Moment;
}

model Missed {
  kind: "missed";

  @doc("How many times, and not when.")
  at: int32;
}

union Outcome {
  seen: Seen,
  missed: Missed,
}

model Visit {
  @unixTime("seconds") startsAt: float64 | null;
  @unixTime("milliseconds", "never") paidAt: int64;
  minutes: int32;
  outcomes: Outcome[];
  reminders: Record<Moment>;
  previous?: Visit;
}

model Trip {
  @harmlessWhen("park", "yard") to?: string;
  @harmlessWhen(false) @needsPerson forGood?: boolean = false;
}

model Home {
  @harmlessWhen(false) @needsPerson sell?: boolean = false;
  @harmlessWhen(false) @needsPerson tearDown?: boolean = false;
}

model Checkup {
  ...Page<string>;
  @failureCount unread: string[];
}

scalar Stamp extends int64;

@error
model Resting {
  @statusCode status: 409;
  message: string;
  details: {
    @unixTime("seconds") until: int64;
  };
}

model Travelled {
  moved: string[];
  @failureCount left: string[];
}

model Delayed {
  @statusCode status: 202;
  left: string[];
  @failureCount lost: string[];
}

model Walk {
  petIds?: string[];

  @doc("""
    Where to go, which can be
    more than one place:
    - the park, or
      the yard
    - the moon
    """)
  places?: string[];
}

@error
model Taken {
  @statusCode status: 409;
  message: string;
  pet: Pet;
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
  @get @route("/{id}/visits") visits(@path id: PetId): Page<Visit>;
  @extension("x-scope", "pets:read pets:write pets:move")
  @post
  @route("/travel")
  travel(@body trip: Trip): Travelled | Delayed;
  @notCommand("Only the door itself calls it.")
  @post
  @route("/door")
  door(): OkResponse;
  @get @route("/checkups") checkups(
    @query @continuationToken after?: string,
  ): Checkup;
  @get @route("/closing") closing(): {
    @header contentType: "application/json";
    @body @unixTime("seconds") closesAt: Stamp;
  };
  @post
  @route("/groom")
  groom(
    @query @harmlessWhen(0) force?: float64 = 0,
    @query @harmlessWhen(9007199254740993) budget?: int64 = 9007199254740993,
  ):
    | {
        @body @failureCount scared: string[];
      }
    | Resting;
  @post
  @route("/feed")
  feed(): Fed | Queued;
  @doc("""
    Change who walks
    and where.
    
    Nobody walks alone.
    """)
  @patch(#{ implicitOptionality: true })
  @route("/walk")
  walk(@body walk: Walk): Pet | Taken | NoContentResponse;
  @patch(#{ implicitOptionality: true })
  @route("/home")
  home(@body home: Home): OkResponse;
  @get @route("/check") check(): Checked;
  @get @route("/health") health(): Health;

  /**
    Wake every pet.

    This comment has no stars. Its second paragraph is text, and no code that Rust compiles.
  */
  @post
  @route("/wake")
  wake(): OkResponse;
}
