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
serde_json = "1"
```

## What becomes what

| TypeSpec                                      | Rust                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `model Label`                                 | `struct Label`, with the fields of the models it extends                                              |
| A model that differs per use                  | `Label` to read, `LabelCreate` and `LabelUpdate` to write. The names are those of the OpenAPI emitter |
| `scalar LabelId extends string`               | `struct LabelId(pub String)`, and the same for numbers                                                |
| `enum Color`, `"red" \| "blue"`               | `enum Color { Red, Blue, Unknown(String) }`. An enum of whole numbers has `Unknown(i64)`              |
| `kind: "cat"`                                 | An enum with one known value, named after the field: `CatKind::Cat`                                   |
| A union of models that differ in one field    | `enum Animal { Cat(Box<Cat>), Dog(Box<Dog>), Unknown(serde_json::Value) }`                            |
| `@discriminator` on a model others extend     | The same kind of enum, with a variant for each of those models                                        |
| `name?: string`                               | `Option<String>`                                                                                      |
| `name: string \| null`                        | `Option<String>`                                                                                      |
| `name?: string \| null`                       | `Option<Option<String>>`: `None` is absent, `Some(None)` is `null`                                    |
| `Record<int32>`, `int32[]`                    | `BTreeMap<String, i32>`, `Vec<i32>`                                                                   |
| `...Record<int32>` in a model                 | A field `additional_properties`                                                                       |
| `utcDateTime`, `plainDate`, `duration`, `url` | `String`, as the server wrote it                                                                      |
| `unknown`                                     | `serde_json::Value`                                                                                   |

A type without a name of its own is named after the field or the operation that uses it. If the contract itself has a value called `Unknown`, that variant is called `UnknownValue`.

A field the contract doesn't have is skipped. A known kind with a missing field is an error, as it is for any struct.

## Diagnostics

| Code                  | Severity | Cause                                                                                                                                  |
| --------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `duplicate-type-name` | error    | Two types would get the same Rust name. Give one of them a `@friendlyName`.                                                            |
| `unsupported-type`    | error    | There is no Rust type that keeps every value, for example for `decimal`, a tuple, or a `@discriminated` union that wraps its variants. |
| `untagged-union`      | warning  | No field tells the variants of a union apart, so the type is `serde_json::Value`.                                                      |
