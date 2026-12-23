# typespec-rust-emitter

A TypeSpec emitter that writes Rust types for everything an HTTP service sends and receives. The types need no repairs afterwards: what goes in comes out unchanged, and a value that a newer server added stays readable.

A typed client and a command line will come from the same emitter later.

## Try it

You need Node, Rust, [just](https://just.systems) and `curl`.

```sh
just install
just check
```

`just check` writes Rust types for a small example and for the whole contract of [remit](https://github.com/remit-mail/reader), and sends samples of every schema through them. The Rust lands in `build/example/rust` and `build/remit/rust`. `just` lists the other recipes.

## Configure

```yaml
emit:
  - "@kattebak/typespec-rust-emitter"
options:
  "@kattebak/typespec-rust-emitter":
    emitter-output-dir: "{cwd}/src/api"
```

The emitter writes three files there: `mod.rs`, `runtime.rs` and `types.rs`. Declare the folder as a module, and give the crate the two libraries the types use:

```rust
mod api;

use api::types::{Label, LabelColor};
```

```toml
serde = { version = "1", features = ["derive"] }
serde_json = { version = "1", features = ["arbitrary_precision", "float_roundtrip"] }
```

Both features keep numbers exact: `float_roundtrip` those the contract types, `arbitrary_precision` those it doesn't, such as in a `Record<unknown>`. `runtime.rs` has a test that fails when one is missing, so `cargo test` in your crate tells you.

A feature counts for your whole program. With `arbitrary_precision`, serde can't read a decimal number through `#[serde(flatten)]`, `#[serde(untagged)]` or `#[serde(tag = "...")]`. It gives an error, not another number. The written types use none of the three.

## What becomes what

| TypeSpec                                      | Rust                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `model Label`                                 | `struct Label`, with the fields of the models it extends                                              |
| A model that differs per use                  | `Label` to read, `LabelCreate` and `LabelUpdate` to write. The names are those of the OpenAPI emitter |
| `scalar LabelId extends string`               | `struct LabelId(pub String)`, and the same for numbers                                                |
| `enum Color`, `"red" \| "blue"`               | `enum Color { Red, Blue, Unknown(String) }`. An enum of whole numbers has `Unknown(i64)`              |
| `kind: "cat"`                                 | An enum with one known value, named after the field: `CatKind::Cat`                                   |
| A union of models that differ in one field    | `enum Animal { Cat(Box<Cat>), Dog(Box<Dog>), Unknown(serde_json::Value) }`                            |
| `name?: string`                               | `Option<String>`, and `null` is an error                                                              |
| `name: string \| null`                        | `Option<String>`, and JSON without the field is an error                                              |
| `name?: string \| null`                       | `Option<Option<String>>`: `None` is absent, `Some(None)` is `null`                                    |
| `Record<int32>`, `int32[]`                    | `BTreeMap<String, i32>`, `Vec<i32>`                                                                   |
| `utcDateTime`, `plainDate`, `duration`, `url` | `String`, as the server wrote it                                                                      |
| `unknown`                                     | `serde_json::Value`                                                                                   |
| An answer with headers or a text body         | `struct ReadFeedResponse200`, with a field for each header and a `body`                               |

A type without a name of its own is named after the field or the operation that uses it. If the contract itself has a value called `Unknown`, that variant is called `UnknownValue`.

A field the contract doesn't have is skipped. A known kind with a missing field is an error, as it is for any struct. So is writing a variant whose `kind` belongs to another variant.

## Diagnostics

| Code                  | Severity | Cause                                                                                          |
| --------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `duplicate-type-name` | error    | Two types would get the same Rust name. Give one of them a `@friendlyName`.                    |
| `unsupported-type`    | error    | The emitter can't write a type that is right for every value. See below.                       |
| `untagged-union`      | warning  | Not exactly one field tells the variants of a union apart, so the type is `serde_json::Value`. |

These are `unsupported-type`:

- Numbers without a size: `decimal`, `numeric`, `integer` and `float`. Use `int32`, `int64` or `float64`.
- `true` or `false` as a type, and a number JavaScript can't hold exactly.
- `@discriminated` unions, and `@discriminator` on a model that others extend. A plain union of models works.
- A model with fields of any name next to its own, such as `...Record<int32>`, or a model that is or extends a `Record`. A plain `Record<int32>` works.
- A body that is neither JSON nor text, such as an image or a form.
- A header of an answer that isn't a string.
- Tuples.
