# typespec-rust-emitter

A TypeSpec emitter that writes a Rust client and a command line for an HTTP service. Types, arguments, help, checks, paging and output come from the contract, and nothing needs repairs afterwards. A value that a newer server added stays readable.

## Install

The package is a file on a [GitHub release](https://github.com/kattebak/typespec-rust-emitter/releases), and npm installs it by its address:

```sh
npm install --save-dev https://github.com/kattebak/typespec-rust-emitter/releases/download/v0.6.0/kattebak-typespec-rust-emitter-0.6.0.tgz
```

```yaml
emit:
  - "@kattebak/typespec-rust-emitter"
options:
  "@kattebak/typespec-rust-emitter":
    emitter-output-dir: "{cwd}/src/api"
```

The emitter writes these files there. Declare the folder as a module: `mod api;`.

| File                                 | Holds                                             |
| ------------------------------------ | ------------------------------------------------- |
| `types.rs`                           | Everything the service sends and receives         |
| `client.rs`                          | A struct for each operation                       |
| `commands.rs`                        | The table of commands                             |
| `http.rs`, `cli.rs` and `runtime.rs` | The runtime, which is the same for every contract |

The crate needs these libraries, and a TLS feature of `reqwest` if yours has the default ones off:

```toml
clap = { version = "4", features = ["wrap_help"] }
reqwest = "0.13"
serde = { version = "1", features = ["derive"] }
serde_json = { version = "1", features = ["float_roundtrip", "preserve_order"] }
tokio = { version = "1", features = ["macros", "rt", "time"] }
```

Without `float_roundtrip`, `serde_json` can change the last digit of a number. Without `preserve_order`, fields print in the order of the alphabet. `runtime.rs` has a test for each, so `cargo test` in your crate tells you when one is missing.

## Command line

```rust
use api::{cli, http::Client};
use std::process::ExitCode;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let matches = clap::Command::new("pets")
        .subcommand_required(true)
        .subcommands(cli::subcommands())
        .get_matches();
    let client = Client::new("https://pets.example.com/api", Some("token"));
    // `find` gives nothing for a command you added yourself.
    let (command, arguments) = cli::find(&matches).expect("every command is generated");
    match command.run(&client, arguments).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            error.exit_code()
        }
    }
}
```

`cli::subcommands()` gives plain `clap` commands, so your own go next to them, and `clap_complete` writes the shell completion for all of them.

**Names.** `listLabels` at `/labels` is `labels list`, and `reportSpam` at `/messages/report-spam` is `messages report-spam`.

**Arguments.** What is in the path comes first, by position. Everything else has a name, also each field of the body.

- A list takes more values: `--ids a b`. In a body, `--empty-ids` sends a list without values. The help says what happens without either one: in a `PATCH` the server keeps what it has, and otherwise no list is sent. A list with a `@minItems` above 0 has no such argument.
- A field of the body that isn't optional and has a default sends that default when you leave it out. In a `PATCH` or a `PUT` it is a required argument, because the default would replace what the server has. A list of plain values is required in a `POST` too.
- A structure takes JSON, and so does a list of them, where `[]` is the empty one.
- A field that can be `null` also has `--no-<name>`.
- A `@secret` takes a file, `--password-file`, so that it stays out of the list of processes. `-` is standard input.
- `--input` takes the whole body from a JSON file, and other arguments replace its fields. The same limits hold for both.

**Help.** The text is the `@doc` of the contract. The lines of one paragraph are joined, and paragraphs, lists and code stay as they are. Indentation that all lines after the first share doesn't count, because a doc comment without stars has it. So put code between two lines of ` ``` `. A text that starts with a list keeps its indentation, so give such a comment stars.

**Output.** An answer prints as `name: value` lines, and a list with `@commandColumns` as a table, with `ACCOUNT ID` above `accountId`. A list with a `@continuationToken` prints every page, as it comes in, when the operation only reads. Any other operation is sent once, and takes the token as an argument. Control characters show as their code, such as `\u{1b}`.

**Times.** Where the contract has a time as a number, a person sees a date in UTC, such as `2026-12-23T09:17:52Z`. `@encode("unixTimestamp", int64)` says that a number is one, and so does `@unixTime`. The details of a refusal have dates too. `--json` keeps the number.

`--json` prints the text the server sent, unchanged. Each page is an answer of its own. The types still read it, so the exit code is the same with and without `--json`.

**Questions.** A `GET` or a `HEAD` runs at once. Every other operation asks first, until the contract says with `@toolEffect` that it is harmless. Without a terminal it refuses, unless it gets `--yes`.

Some operations erase or send only when a field says so. With `@harmlessWhen` on that field the command asks only then:

```typespec
model DeleteInput {
  ids: string[];
  @harmlessWhen(false) permanent?: boolean = false;
}
```

It asks unless every field with the mark has a value from its mark, also when the value comes from `--input`. The command compares every digit of a number. A field that isn't there counts as its default in the contract. Without a default the contract doesn't say what the server does, so the command asks. It also asks when the field is missing from the body of a `PATCH`, because there it keeps the value it had.

With `@needsPerson` next to it, as in `@harmlessWhen(false) @needsPerson permanent?: boolean = false;`, only a person can confirm any other value, or a missing field that isn't harmless. The command then asks in a terminal, also with `--yes`, and refuses without one. The help says so.

**Exit codes.** 0 only for an answer that the contract has, 2 for wrong use, and 1 for anything else, also when a `@failureCount` says that a part wasn't done or a `@failsWhen` that it failed. A page with such failures is the last one, and shows them. A program that stops reading early, such as `head`, is no error for a command that reads. After a change it is, so that a lost result shows.

### Marks in the contract

```typespec
import "@kattebak/typespec-rust-emitter";
import "@kattebak/typespec-mcp-emitter";
import "@typespec/openapi";

using Kattebak.Rust;
using Kattebak.Mcp;
using TypeSpec.OpenAPI;

@commandName("folders list")
@commandColumns("fullPath", "unseenCount")
@extension("x-scope", "mail:read")
op listMailboxes(): MailboxList;
```

| Mark                                 | Effect                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@commandName("a b")`                | Replaces the derived name.                                                                                                                                                                                                                                                                                        |
| `@commandColumns("a", "b")`          | Prints the items of a list as a table of these fields.                                                                                                                                                                                                                                                            |
| `@toolEffect(ToolEffect...)`         | `Read` and `Change` run at once, and `Destroy` asks first. Without a mark, a `GET` or a `HEAD` counts as `Read` and the rest as `Destroy`. An operation that sends mail needs `Destroy` too, because nobody can take it back.                                                                                     |
| `@harmlessWhen(value, ...)`          | On a parameter or a field of the body: the values with which the operation erases or sends nothing. See above. With this mark an operation counts as `Destroy`, whatever its `@toolEffect` is.                                                                                                                    |
| `@needsPerson`                       | Next to a `@harmlessWhen`: only a person in a terminal can confirm another value, and `--yes` doesn't count. See above.                                                                                                                                                                                           |
| `@unixTime("milliseconds", "never")` | On a number, or a scalar that is one: it is a time since 1970, in `"seconds"` or `"milliseconds"`. The second value is optional. It is the word for 0, where that isn't a time.                                                                                                                                   |
| `@failureCount`                      | On the body of an answer, or a field of it, that counts or lists what the server didn't do. The command prints the answer, and ends with 1 unless that is 0 or empty. It has to be a whole number or a list, and can't be optional.                                                                               |
| `@failsWhen(value, ...)`             | On a field of the body of an answer: the values that say that it failed, such as `false` for a connection that was tested. The command prints the answer and ends with 1, as with `@failureCount`. A field that isn't there is no failure. In an answer with variants it goes on the field that tells them apart. |
| `@notCommand("reason")`              | Leaves the operation out of the commands, or every operation of an interface or a namespace. An interface that extends one with the mark has it too. The client keeps it, and so do other generators.                                                                                                             |
| `@notTool("reason")`                 | The same, for the tools of typespec-mcp-emitter as well.                                                                                                                                                                                                                                                          |
| An OpenAPI extension                 | With the option `permission-extension: "x-scope"`, the help names the permission that `@extension("x-scope")` holds. More of them are a list, or have a space between, as in the `scope` of OAuth.                                                                                                                |

All of them are optional. `@toolEffect` and `@notTool` are those of [typespec-mcp-emitter](https://github.com/kattebak/typespec-mcp-emitter), 1.2.0 or later or 2.x.

## Client

```rust
use api::client::{DeleteMessages, DeleteMessagesRefusal, ListLabels};
use api::http::Error;

let labels = client.send(&ListLabels { account_id, continuation_token: None }).await?;

match client.send(&DeleteMessages { body }).await {
    Err(Error::Refused { refusal: DeleteMessagesRefusal::Conflict(conflict), .. }) => { /* conflict.code */ }
    result => { result?; }
}
```

| `Error`      | When                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid`    | The values can't make a request. Nothing was sent.                                                                               |
| `Lost`       | The server can't be reached, or its answer never came. The text warns when the server may have made the change.                  |
| `Refused`    | The server said no, or gave a status the contract doesn't have. `refusal` has a variant for each status in the contract.         |
| `Unreadable` | The answer isn't what the contract declares. The text has the `x-correlation-id` of the answer, so that the server can be fixed. |

The text of an error calls an operation by its command, such as `labels list`, or by its operation id when it isn't a command. `reply.call.operation` always has the id.

An answer counts only when its status, its content type and whether it has a body are what the contract declares, and its type can read it. A charset counts when the contract declares one. An empty text is no body. `http::read` holds every answer to this, for the client and for the commands, with and without `--json`.

Only an operation that reads is ever sent again: a `GET` or a `HEAD`, or one with `@toolEffect(ToolEffect.Read)`. After a 429 with `Retry-After` in seconds the client says that the server is busy, waits and tries again, ten times in all. It waits as long as the server asks, and at least 1, 2, 4 and so on up to 60 seconds. After the last try you get the refusal.

A change is sent once. A 429 doesn't prove that the server did nothing, and neither does a 500, so the text of both warns that the change may have been made.

A 404, a 405 or a 501 that the contract doesn't have can come from a server that is older than the program. It can also be about a record that isn't there yet, or come from a wrong address or a proxy. So the text has the server's own sentence first, and then says that the server may be older.

## Types

| TypeSpec                                      | Rust                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `model Label`                                 | `struct Label`, with the fields of the models it extends                                              |
| A model that differs per use                  | `Label` to read, `LabelCreate` and `LabelUpdate` to write. The names are those of the OpenAPI emitter |
| `scalar LabelId extends string`               | `struct LabelId(pub String)`, and the same for numbers                                                |
| `enum Color`, `"red" \| "blue"`               | `enum Color { Red, Blue, Unknown(String) }`. An enum of whole numbers has `Unknown(i64)`              |
| `kind: "cat"`                                 | An enum with one known value, named after the field: `CatKind::Cat`                                   |
| More than one answer, or refusal              | An enum with a variant for each status, and a `Box` around a type of more than 200 bytes              |
| A union of models that differ in one field    | `enum Animal { Cat(Box<Cat>), Dog(Box<Dog>), Unknown(serde_json::Value) }`                            |
| `name?: string`                               | `Option<String>`, and `null` is an error                                                              |
| `name: string \| null`                        | `Option<String>`, and JSON without the field is an error                                              |
| `name?: string \| null`                       | `Option<Option<String>>`: `None` is absent, `Some(None)` is `null`                                    |
| `Record<int32>`, `int32[]`                    | `BTreeMap<String, i32>`, `Vec<i32>`                                                                   |
| `utcDateTime`, `plainDate`, `duration`, `url` | `String`, as the server wrote it                                                                      |
| `unknown`                                     | `serde_json::Value`                                                                                   |
| An answer with headers or a text body         | `struct ReadFeedResponse200`, with a field for each header and a `body`                               |

A type without a name of its own is named after the field or the operation that uses it. If the contract itself has a value called `Unknown`, that variant is called `UnknownValue`.

A number the contract doesn't type, such as in a `Record<unknown>`, is read as a whole number of 64 bits or else as an `f64`. That holds every number a JavaScript server can send.

A field the contract doesn't have is skipped. A known kind with a missing field is an error, as it is for any struct. So is writing a variant whose `kind` belongs to another variant.

## Diagnostics

| Code                       | Severity | Cause                                                                                                                       |
| -------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `duplicate-command-name`   | error    | Two operations would be the same command. Give one of them a `@commandName`.                                                |
| `duplicate-type-name`      | error    | Two types would get the same Rust name. Give one of them a `@friendlyName`.                                                 |
| `invalid-command-name`     | error    | A `@commandName` isn't lowercase words with one space between them.                                                         |
| `empty-not-command-reason` | error    | A `@notCommand` has no reason.                                                                                              |
| `invalid-failure-count`    | error    | Something with `@failureCount` is optional, or is neither a whole number nor a list.                                        |
| `invalid-fails-when`       | error    | A field can't have a value of its `@failsWhen`.                                                                             |
| `invalid-unix-time`        | error    | Something with `@unixTime` isn't a number in JSON.                                                                          |
| `misplaced-mark`           | error    | A command reaches a `@harmlessWhen`, `@needsPerson`, `@failureCount`, `@failsWhen` or `@unixTime` it cannot use. See below. |
| `unknown-command-column`   | error    | The items of the answer don't have a field from `@commandColumns`, or there is no list.                                     |
| `unsupported-type`         | error    | The emitter can't write a type that is right for every value. See below.                                                    |
| `untagged-union`           | warning  | Not exactly one field tells the variants of a union apart, so the type is `serde_json::Value`.                              |

No mark gets lost without a word. The emitter compares every mark that a command can reach in the contract with the marks the command uses, and one that is left over is `misplaced-mark`. A `@harmlessWhen` has to be on a parameter or a field of the body itself. A `@needsPerson` has to be next to one. A `@failureCount` has to be on the body of an answer or a field of it. A `@failsWhen` has to be on a field of the body of an answer, or on the one that tells its variants apart. A `@unixTime` can be anywhere in an answer, but not in a union that became JSON. A field that replaces one of a base model needs the mark itself. The marks of an operation that isn't a command don't count, and neither does a `@failureCount` or a `@failsWhen` in a refusal or a `@unixTime` in a request.

These are `unsupported-type`:

- Numbers without a size: `decimal`, `numeric`, `integer` and `float`. Use `int32`, `int64` or `float64`.
- `true` or `false` as a type, and a number JavaScript can't hold exactly. As a default or in a `@harmlessWhen` such a number is fine, but not inside a list or a structure.
- `@discriminated` unions, and `@discriminator` on a model that others extend. A plain union of models works.
- A model with fields of any name next to its own, such as `...Record<int32>`, or a model that is or extends a `Record`. A plain `Record<int32>` works.
- A body that is neither JSON nor text, such as an image or a form.
- A header of an answer that isn't a string.
- Tuples.
- A cookie, a parameter that is a structure, and a path parameter that is optional, a list or keeps its slashes.
- Two answers with one status and different types, an answer that can lack its body, and a body in the answer to a `HEAD`.

## From 0.5.0 to 0.6.0

- **In the body of a `PUT`, a field that isn't optional and has a default is now a required argument**, as in a `PATCH`. Give it as an argument or in the `--input` file, or the command ends with 2. The command sent that default before, over the value that the server had. A list of plain values already was required. For a list of structures, `[]` is the empty one.
- **Indentation that all lines of a doc share after the first is gone** from the help and from the doc comments in Rust. In a comment without stars the second paragraph was code, and `cargo test` in a library compiled it. Code that is only indented, with nothing less indented after the first line, is now text. Put it between two lines of ` ``` `.

## From 0.4.0 to 0.5.0

`cli::Failures` has a new field, `values`, for who builds one by hand.

## From 0.3.0 to 0.4.0

`cli::Effect` has a new variant, `DestroyByPerson`, so a program with a `match` of its own on every `Effect` has to add it. An `--input` file for a body with fields now always has to hold a JSON object.

## From 0.2.0 to 0.3.0

Most programs compile without a change. These are the exceptions:

- **An answer or a refusal of more than 200 bytes is in a `Box`** when its enum has a variant for each status. Reading its fields still compiles. Write `*answer` for the value itself, and `Box::new(...)` where you make one. A pattern can't look inside a `Box`, so `Ok(Pet { id, .. })` becomes `Ok(pet)`, with `let Pet { id, .. } = *pet;` after it.
- **Three structs have a new field**, for who builds them by hand: `http::Call` has `name`, `cli::Command` has `heads` and `cli::Argument` has `emptied_by`.

These change what a command does or prints, for who has a script or a test on it:

- An error has the command and not the operation id. After a 404, a 405 or a 501 that the contract doesn't have, it starts with the server's own sentence.
- The heads of a table are words: `ACCOUNT ID`, and not `ACCOUNTID`. `--json` is the same.
- In the body of a `PATCH`, a field that isn't optional and has a default is now a required argument. Give it as an argument or in the `--input` file, or the command ends with 2. The command sent that default before, over the value that the server had.

## Work on it

You need Node, Rust, [just](https://just.systems) and `curl`.

```sh
just install
just check
```

`just check` writes the Rust for a small example and for the whole contract of [remit](https://github.com/remit-mail/reader). It sends samples of every schema through the types, compares every command with the OpenAPI document of the same contract, and runs both command lines against a server that gives fixed answers. `test/rust/target/release/remit labels list --help` then shows the help of remit's contract.

**Release.** Change `version` in `package.json` in your pull request. When it is merged and the checks pass on `main`, CI puts the package on a new release. It is the file that the checks installed and used. When the release job breaks off, rerun it, and delete the draft that the first run left. Without a new version there is no release. A change that breaks the crates that use this is a new major version.
