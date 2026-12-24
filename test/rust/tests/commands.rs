mod server;

use server::Server;
use std::io::Write;
use std::process::{Command, Stdio};

const REMIT: &str = env!("CARGO_BIN_EXE_remit");
const EXAMPLE: &str = env!("CARGO_BIN_EXE_example");
const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaa";

struct Outcome {
    code: i32,
    stdout: String,
    stderr: String,
}

/// Runs a command line without a terminal, as a script does.
fn run(program: &str, address: &str, arguments: &[&str], input: &str) -> Outcome {
    let mut child = Command::new(program)
        .args(arguments)
        .env("SERVER", address)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // A command that reads no input can be gone already.
    let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
    let output = child.wait_with_output().unwrap();
    Outcome {
        code: output.status.code().unwrap(),
        stdout: String::from_utf8(output.stdout).unwrap(),
        stderr: String::from_utf8(output.stderr).unwrap(),
    }
}

/// Runs a command line in a terminal, where `input` is what a person types.
fn run_in_terminal(program: &str, address: &str, arguments: &[&str], input: &str) -> Outcome {
    let line = [&[program], arguments].concat().join(" ");
    let script = ["--quiet", "--return", "--command", &line, "/dev/null"];
    run("script", address, &script, input)
}

fn body(request: &str) -> &str {
    request.split_once("\r\n\r\n").unwrap().1
}

#[test]
fn clap_accepts_every_command() {
    for subcommands in [
        samples::example::cli::subcommands(),
        samples::remit::cli::subcommands(),
    ] {
        clap::Command::new("test")
            .subcommands(subcommands)
            .debug_assert();
    }
}

#[test]
fn help_shows_the_text_of_the_contract() {
    let help = |arguments: &[&str]| run(REMIT, "", arguments, "").stdout;
    let list = help(&["labels", "list", "--help"]);
    assert!(
        list.starts_with("List labels\n\nLabel item returned by list/get/create"),
        "{list}"
    );
    assert!(
        list.contains("Usage: remit labels list [OPTIONS] <account-id>"),
        "{list}"
    );
    let create = help(&["labels", "create", "--help"]);
    assert!(
        create.contains("Human-readable label name (display)"),
        "{create}"
    );
    assert!(
        create.contains("[possible values: Default, Red, Orange,"),
        "{create}"
    );
}

#[test]
fn json_is_every_page_as_the_server_sent_it() {
    let pages = [
        "{\"items\": [ ],\n \"new\":1.0, \"continuationToken\":\"p&2\"}",
        r#"{"items":[],"added":"later"}"#,
    ];
    let server = Server::new(&[
        (
            "200 OK",
            "{\"items\": [ ],\n \"new\":1.0, \"continuationToken\":\"p&2\"}",
        ),
        ("200 OK", r#"{"items":[],"added":"later"}"#),
    ]);
    let outcome = run(
        REMIT,
        &server.address,
        &["labels", "list", ID, "--json"],
        "",
    );
    assert_eq!(outcome.stdout, format!("{}\n{}\n", pages[0], pages[1]));
    assert_eq!(outcome.code, 0);
    let requests = server.requests();
    assert!(requests[0].starts_with(&format!("GET /api/accounts/{ID}/labels HTTP")));
    assert!(requests[1].contains("/labels?continuationToken=p%262 HTTP"));
}

#[test]
fn a_page_after_the_first_continues_the_table() {
    macro_rules! pet {
        ($id:literal, $name:literal) => {
            concat!(
                r#"{"id":""#,
                $id,
                r#"","name":""#,
                $name,
                r#"","type":{"kind":"bird"},"weight":null,"color":"green","priority":1,"#,
                r#""size":"small","mood":"x","onlyWarm":"red","labels":{},"option":{"value":"x"},"#,
                r#""rule":{"version":0},"document":{},"followers":"1","bornAt":0,"$ref":"r","#,
                r#""nested":{"2fa":true,"level":1},"either":"x"}"#
            )
        };
    }
    let server = Server::new(&[
        (
            "200 OK",
            concat!(
                r#"{"items":["#,
                pet!("1", "Tom\\u001b[2J\\n"),
                r#"],"next":"2"}"#
            ),
        ),
        (
            "200 OK",
            concat!(r#"{"items":["#, pet!("22", "Al"), r#"],"total":2}"#),
        ),
    ]);
    let outcome = run(EXAMPLE, &server.address, &["pets", "list"], "");
    assert_eq!(outcome.stderr, "");
    assert_eq!(
        outcome.stdout,
        r#"ID  NAME            COLOR  NESTED
1   Tom\u{1b}[2J\n  green  {"2fa":true,"level":1}
22  Al              green  {"2fa":true,"level":1}

total: 2
"#
    );
    assert!(server.requests()[1].starts_with("GET /api/pets?after=2 HTTP"));
}

#[test]
fn an_answer_without_columns_is_a_line_for_each_field() {
    let server = Server::new(&[
        (
            "200 OK",
            r#"{"items":[{"labelId":"l","accountConfigId":"c","name":"Work \u202ekrow","color":"Mauve","createdAt":1,"updatedAt":2,"filterCount":0,"folders":[{"accountId":"a","state":"Moved","to":[1,{}]}]},{"labelId":"m","accountConfigId":"c","name":"","color":"Red","createdAt":1,"updatedAt":2,"filterCount":0,"folders":[]}]}"#,
        ),
        ("200 OK", r#"{"raw":"Subject: Hi\r\n\r\n\u001b[2JHello"}"#),
    ]);
    let list = run(REMIT, &server.address, &["labels", "list", ID], "");
    assert_eq!(
        list.stdout,
        r#"labelId: l
accountConfigId: c
name: Work \u{202e}krow
color: Mauve
createdAt: 1
updatedAt: 2
filterCount: 0
folders:
  - accountId: a
    state: Moved
    to:
      - 1
      - none

labelId: m
accountConfigId: c
name: 
color: Red
createdAt: 1
updatedAt: 2
filterCount: 0
folders: none
"#
    );
    let raw = run(REMIT, &server.address, &["raw", "get", ID], "");
    assert_eq!(raw.stdout, "raw:\n  Subject: Hi\n  \n  \\u{1b}[2JHello\n");
    server.requests();
}

#[test]
fn an_answer_the_types_refuse_ends_with_1_and_json_still_shows_it() {
    let answer = (
        "200 OK\r\nx-correlation-id: c-42",
        r#"{"items":[{"labelId":"l"}]}"#,
    );
    let server = Server::new(&[answer, answer]);
    let outcome = run(REMIT, &server.address, &["labels", "list", ID], "");
    assert_eq!((outcome.code, outcome.stdout.as_str()), (1, ""));
    let trace = "(\"labels list\", correlation id c-42)\n";
    assert!(outcome.stderr.ends_with(trace), "{}", outcome.stderr);
    let outcome = run(
        REMIT,
        &server.address,
        &["labels", "list", ID, "--json"],
        "",
    );
    assert_eq!(
        (outcome.code, outcome.stdout),
        (1, format!("{}\n", answer.1))
    );
    assert!(outcome.stderr.ends_with(trace), "{}", outcome.stderr);
    server.requests();
}

#[test]
fn arguments_become_the_body_and_replace_that_of_a_file() {
    let server = Server::new(&[("204 No Content", ""), ("204 No Content", "")]);
    let create = ["labels", "create", ID, "--json", "--yes"];
    run(
        REMIT,
        &server.address,
        &[&create[..], &["--name", "Work"]].concat(),
        "",
    );
    let input = r#"{"name":"Work","color":"Red","addedLater":[1]}"#;
    let from_input = [&create[..], &["--name", "Play", "--input", "-"]].concat();
    run(REMIT, &server.address, &from_input, input);
    let requests = server.requests();
    assert_eq!(body(&requests[0]), r#"{"name":"Work","color":"Default"}"#);
    assert_eq!(
        body(&requests[1]),
        r#"{"name":"Play","color":"Red","addedLater":[1]}"#
    );
}

#[test]
fn each_kind_of_argument_becomes_its_json() {
    let answer = ("403 Forbidden", r#"{"code":"no","message":"No"}"#);
    let server = Server::new(&[answer, answer]);
    let send = |arguments: &[&str]| {
        let outcome = run(
            REMIT,
            &server.address,
            &[arguments, &["--yes"]].concat(),
            "hush\n",
        );
        assert_eq!(outcome.stderr, "No (no)\n");
    };
    send(&[
        "accounts",
        "update",
        ID,
        "--imap-port",
        "993",
        "--imap-tls",
        "--smtp-tls=false",
        "--password-file",
        "-",
        "--compose-languages",
        "nl",
        "en",
        "--muted",
        "null",
    ]);
    send(&["folder-roles", "appoint", ID, "Trash", "--no-mailbox-id"]);
    let requests = server.requests();
    assert_eq!(
        body(&requests[0]),
        r#"{"password":"hush","imapPort":993,"imapTls":true,"smtpTls":false,"composeLanguages":["nl","en"],"muted":null}"#
    );
    assert_eq!(body(&requests[1]), r#"{"mailboxId":null}"#);
}

#[test]
fn an_empty_list_is_sent_and_no_list_is_not() {
    let done = ("204 No Content", "");
    for (arguments, input, expected) in [
        (&[][..], "", "{}"),
        (&["--empty-pet-ids"], "", r#"{"petIds":[]}"#),
        (&["--pet-ids", "1", "2"], "", r#"{"petIds":["1","2"]}"#),
        (
            &["--empty-pet-ids", "--input", "-"],
            r#"{"petIds":["1"],"places":["park"]}"#,
            r#"{"petIds":[],"places":["park"]}"#,
        ),
    ] {
        let server = Server::new(&[done]);
        let all = [&["pets", "walk", "--yes"], arguments].concat();
        let outcome = run(EXAMPLE, &server.address, &all, input);
        assert_eq!(outcome.code, 0, "{all:?}: {}", outcome.stderr);
        assert_eq!(body(&server.requests()[0]), expected);
    }
    for arguments in [&["--pet-ids"][..], &["--pet-ids", "1", "--empty-pet-ids"]] {
        let all = [&["pets", "walk", "--yes"], arguments].concat();
        let outcome = run(EXAMPLE, "http://127.0.0.1:9", &all, "");
        assert_eq!(outcome.code, 2, "{all:?}: {}", outcome.stderr);
    }
}

#[test]
fn help_joins_the_lines_of_a_paragraph_and_keeps_a_list() {
    let help = run(EXAMPLE, "", &["pets", "walk", "--help"], "").stdout;
    for text in [
        "Change who walks and where.\n\nNobody walks alone.\n",
        "Where to go, which can be more than one place:\n",
        " - the park, or the yard\n",
        "Without this and --places, the server keeps what it has",
    ] {
        assert!(help.contains(text), "{help}");
    }
}

#[test]
fn wrong_use_ends_with_2_and_sends_nothing() {
    let refuse = |arguments: &[&str], input: &str, reason: &str| {
        let outcome = run(REMIT, "http://127.0.0.1:9", arguments, input);
        assert_eq!(outcome.code, 2, "{arguments:?}: {}", outcome.stderr);
        assert!(
            outcome.stderr.contains(reason),
            "{arguments:?}: {}",
            outcome.stderr
        );
    };
    let too_many = [
        &[
            "messages",
            "move",
            "--destination-mailbox-id",
            ID,
            "--message-ids",
        ],
        &[ID; 101][..],
    ]
    .concat();
    refuse(&too_many, "", "--message-ids: it takes at most 100 values");
    let input = format!(
        r#"{{"destinationMailboxId":"{ID}","messageIds":["{}"]}}"#,
        [ID; 101].join("\",\"")
    );
    refuse(
        &["messages", "move", "--input", "-"],
        &input,
        "--message-ids: it takes at most 100 values",
    );
    refuse(
        &["labels", "create", ID, "--input", "-"],
        r#"{"name":"x","color":"Rde"}"#,
        "--color: it can't be \"Rde\"",
    );
    refuse(
        &["labels", "list", "short"],
        "",
        "it takes at least 25 characters",
    );
    refuse(&["labels", "create", ID], "", "--name");
    refuse(
        &["labels", "create", ID, "--name", "x", "--color", "Rde"],
        "",
        "possible values: Default, Red",
    );
    refuse(
        &["labels", "create", ID, "--input", "-"],
        "{}",
        "missing field `name`",
    );
    refuse(
        &["labels", "create", ID, "--input", "-"],
        "[",
        "EOF while parsing",
    );
    refuse(
        &["people", "sign-out", "..", "--yes"],
        "",
        "userId can't be \"..\"",
    );
    let question = "may be impossible to undo. Add --yes";
    refuse(&["labels", "delete", ID, ID], "", question);
    // Nothing in the contract says yet that these are safe, or that they aren't.
    refuse(&["outbox", "send", ID], "", question);
    refuse(&["trash", "empty", ID], "", question);
    refuse(&["messages", "delete", "--message-ids", ID], "", question);
}

/// An answer of each kind, and what a login page or a broken server makes of it.
#[test]
fn only_an_answer_of_the_contract_ends_with_0() {
    let html = "200 OK\r\ncontent-type: text/html";
    let page = "<html>Sign in</html>";
    let pet = r#"{"id":"1","name":"Al","type":{"kind":"bird"},"weight":null,"color":"green","priority":1,"size":"small","mood":"x","onlyWarm":"red","labels":{},"option":{"value":"x"},"rule":{"version":0},"document":{},"followers":"1","bornAt":0,"$ref":"r","nested":{"2fa":true,"level":1},"either":"x"}"#;
    let fed = r#"{"fed":2,"missed":0}"#;
    let refused = r#"{"code":"no","message":"No"}"#;
    let moved = "302 Found\r\nlocation: /app";
    let plain = "200 OK\r\ncontent-type: text/plain";
    let delete: &[&str] = &["labels", "delete", ID, ID, "--yes"];
    let callback: &[&str] = &["callback", "microsoft", "--code", "c", "--state", "s"];
    let json: &[&str] = &["pets", "feed", "--yes"];
    let headers: &[&str] = &["name", "rename", "7", "--name", "Al", "--yes"];
    let text: &[&str] = &["pets", "story", "7"];
    let nothing: &[&str] = &["pets", "wake", "--yes"];
    let feed: &[&str] = &["calendar", "get", "t"];
    let calendar =
        "200 OK\r\netag: e\r\nlast-modified: l\r\ncontent-type: Text/Calendar; charset=\"UTF\\-8\"";
    let unknown = "which the contract doesn't have";
    let no_body = "can't be read: it has no body";
    let extra_body = "can't be read: the contract has no body for it";
    let is_html = "can't be read: its content type is text/html";
    for (program, arguments, right, wrong) in [
        (
            EXAMPLE,
            json,
            ("200 OK", fed),
            &[
                ("200 OK", "", no_body),
                ("200 OK", r#"{"fed":0,"missed":2}"#, "missed is 2"),
                // Only the other answer has a mark on this field.
                ("202 Accepted", r#"{"late":2,"missed":0}"#, "late is 2"),
                ("201 Created", fed, unknown),
                (html, fed, is_html),
                (html, page, is_html),
                (plain, fed, "its content type is text/plain"),
                ("200 OK\r\ncontent-type:", fed, "its content type is"),
            ][..],
        ),
        (
            EXAMPLE,
            json,
            ("202 Accepted", r#"{"late":0,"missed":2}"#),
            &[],
        ),
        (
            EXAMPLE,
            headers,
            ("200 OK\r\nx-request-id: r", pet),
            &[
                ("200 OK", "", no_body),
                (html, pet, is_html),
                ("202 Accepted", pet, unknown),
            ],
        ),
        (
            EXAMPLE,
            text,
            (plain, "Once"),
            &[
                (plain, "", no_body),
                (html, page, is_html),
                ("200 OK", "\"Once\"", "its content type is application/json"),
            ],
        ),
        (
            REMIT,
            feed,
            (calendar, "BEGIN:VCALENDAR"),
            &[
                (
                    "200 OK\r\ncontent-type: text/calendar; charset=latin1",
                    "BEGIN:VCALENDAR",
                    "its content type is text/calendar; charset=latin1",
                ),
                (
                    "200 OK\r\ncontent-type: text/calendar; note=\"; charset=utf-8\"",
                    "BEGIN:VCALENDAR",
                    "its content type is text/calendar; note=",
                ),
                (
                    "200 OK\r\ncontent-type: text/calendar",
                    "BEGIN:VCALENDAR",
                    "its content type is text/calendar",
                ),
            ],
        ),
        (
            EXAMPLE,
            nothing,
            ("200 OK", ""),
            &[
                ("200 OK", "{}", extra_body),
                (html, page, extra_body),
                ("204 No Content", "", unknown),
            ],
        ),
        (
            REMIT,
            callback,
            (moved, ""),
            &[
                (moved, "{}", extra_body),
                (moved, page, extra_body),
                ("302 Found", "", "missing field `location`"),
            ],
        ),
        (
            REMIT,
            delete,
            ("204 No Content", ""),
            &[
                ("202 Accepted", "", unknown),
                (html, page, unknown),
                (moved, "", unknown),
                ("403 Forbidden", refused, "No (no)\n"),
                ("403 Forbidden", "", no_body),
                ("403 Forbidden\r\ncontent-type: text/html", refused, is_html),
            ],
        ),
    ] {
        let wrong = wrong
            .iter()
            .map(|(head, body, reason)| ((*head, *body), 1, *reason));
        for (answer, code, reason) in std::iter::once((right, 0, "")).chain(wrong) {
            for mode in [&[][..], &["--json"]] {
                let server = Server::new(&[answer]);
                let arguments = [arguments, mode].concat();
                let outcome = run(program, &server.address, &arguments, "");
                let about = format!("{arguments:?} {answer:?}: {}", outcome.stderr);
                assert_eq!(outcome.code, code, "{about}");
                assert_eq!(outcome.stderr.is_empty(), code == 0, "{about}");
                assert!(outcome.stderr.contains(reason), "{about}");
                server.requests();
            }
        }
    }
}

#[test]
fn a_refusal_ends_with_1_and_keeps_its_json() {
    let answer = (
        "403 Forbidden",
        r#"{"code":"forbidden","message":"Not \u001b[31mallowed","details":{"scope":"mail:act"}}"#,
    );
    let server = Server::new(&[answer, answer]);
    let delete = ["labels", "delete", ID, ID, "--yes"];
    let sentence = "Not \\u{1b}[31mallowed (forbidden)\n  scope: mail:act\n";
    let outcome = run(REMIT, &server.address, &delete, "");
    assert_eq!((outcome.code, outcome.stdout.as_str()), (1, ""));
    assert_eq!(outcome.stderr, sentence);
    let outcome = run(
        REMIT,
        &server.address,
        &[&delete[..], &["--json"]].concat(),
        "",
    );
    assert_eq!(outcome.code, 1);
    assert_eq!(outcome.stdout, format!("{}\n", answer.1));
    assert_eq!(outcome.stderr, sentence);
    server.requests();
}

#[test]
fn only_a_command_that_reads_accepts_a_reader_that_stops_early() {
    let page = ("200 OK", r#"{"items":[],"continuationToken":"2"}"#);
    let refusal = ("403 Forbidden", r#"{"code":"no","message":"No"}"#);
    let fed = ("200 OK", r#"{"fed":2,"missed":0}"#);
    let list: &[&str] = &["labels", "list", ID, "--json"];
    let feed: &[&str] = &["pets", "feed", "--yes"];
    for (program, arguments, answer, code, stderr) in [
        (REMIT, list, page, 0, ""),
        (REMIT, list, refusal, 1, "No (no)\n"),
        (EXAMPLE, feed, fed, 1, "The server accepted it, but"),
    ] {
        let server = Server::new(&[answer]);
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        let output = Command::new(program)
            .args(arguments)
            .env("SERVER", &server.address)
            .stdout(writer)
            .output()
            .unwrap();
        let found = String::from_utf8(output.stderr).unwrap();
        assert!(found.starts_with(stderr), "{found}");
        assert_eq!(found.is_empty(), stderr.is_empty(), "{found}");
        assert_eq!(output.status.code(), Some(code));
        server.requests();
    }
}

#[test]
fn a_person_sees_dates_and_a_script_the_numbers() {
    let answer = (
        "200 OK",
        r#"{"items":[{"startsAt":1766484000.5,"paidAt":0,"minutes":30,"outcomes":[{"kind":"seen","at":1766484000999},{"kind":"missed","at":2},{"kind":"new","at":3}],"reminders":{"first":-1},"previous":{"startsAt":null,"paidAt":1,"minutes":0,"outcomes":[],"reminders":{"far":9007199254740991}}}]}"#,
    );
    let server = Server::new(&[answer, answer]);
    let visits = ["pets", "visits", "7"];
    let outcome = run(EXAMPLE, &server.address, &visits, "");
    assert_eq!(outcome.stderr, "");
    assert_eq!(
        outcome.stdout,
        "startsAt: 2025-12-23T10:00:00Z
paidAt: never
minutes: 30
outcomes:
  - kind: seen
    at: 2025-12-23T10:00:00Z
  - kind: missed
    at: 2
  - kind: new
    at: 3
reminders:
  first: 1969-12-31T23:59:59Z
previous:
  startsAt: none
  paidAt: 1970-01-01T00:00:00Z
  minutes: 0
  outcomes: none
  reminders:
    far: 9007199254740991
"
    );
    let json = [&visits[..], &["--json"]].concat();
    let outcome = run(EXAMPLE, &server.address, &json, "");
    assert_eq!(outcome.stdout, format!("{}\n", answer.1));
    server.requests();
}

/// Without a terminal a question is a refusal, so nothing reaches a server.
#[test]
fn only_what_the_contract_calls_harmless_goes_on_without_a_question() {
    let done = ("200 OK", r#"{"moved":["7"],"left":[]}"#);
    let travel = ["pets", "travel"];
    for (arguments, input) in [
        (&["--to", "park"][..], ""),
        (&["--to", "yard", "--for-good=false"], ""),
        (&["--input", "-"], r#"{"to":"park"}"#),
        (&["--input", "-", "--to", "park"], r#"{"to":"moon"}"#),
        (&["--to", "moon", "--yes"], ""),
        (&["--to", "moon", "--for-good=false", "--yes"], ""),
    ] {
        let server = Server::new(&[done]);
        let all = [&travel[..], arguments].concat();
        let outcome = run(EXAMPLE, &server.address, &all, input);
        assert_eq!(outcome.code, 0, "{all:?}: {}", outcome.stderr);
        server.requests();
    }
    for (arguments, input) in [
        (&[][..], ""),
        (&["--to", "moon"], ""),
        (&["--to", "Park"], ""),
        (&["--for-good=false"], ""),
        (&["--input", "-"], r#"{"to":"moon","forGood":false}"#),
        (&["--input", "-", "--to", "moon"], r#"{"to":"park"}"#),
    ] {
        let all = [&travel[..], arguments].concat();
        let outcome = run(EXAMPLE, "http://127.0.0.1:9", &all, input);
        let question = "may be impossible to undo. Add --yes";
        assert_eq!(outcome.code, 2, "{all:?}: {}", outcome.stderr);
        assert!(outcome.stderr.contains(question), "{}", outcome.stderr);
    }
}

#[test]
fn a_field_that_needs_a_person_is_refused_without_a_terminal() {
    for (arguments, input) in [
        (&["--to", "park", "--for-good"][..], ""),
        (&["--to", "park", "--for-good", "--yes"], ""),
        (&["--to", "moon", "--for-good", "--yes"], ""),
        (
            &["--input", "-", "--yes"],
            r#"{"to":"park","forGood":true}"#,
        ),
        (
            &["--input", "-", "--yes"],
            r#"{"to":"park","forGood":false,"forGood":true}"#,
        ),
    ] {
        let all = [&["pets", "travel"], arguments].concat();
        let outcome = run(EXAMPLE, "http://127.0.0.1:9", &all, input);
        assert_eq!(outcome.code, 2, "{all:?}");
        assert_eq!(
            outcome.stderr,
            "pets travel may be impossible to undo, because of --for-good. A person has to confirm it in a terminal, and --yes doesn't count.\n"
        );
    }
}

#[test]
fn only_an_answer_in_a_terminal_confirms_a_field_that_needs_a_person() {
    let question = "pets travel may be impossible to undo, because of --for-good. Go on? [y/N]";
    let travel = ["pets", "travel", "--to", "park", "--for-good", "--yes"];
    let outcome = run_in_terminal(EXAMPLE, "http://127.0.0.1:9", &travel, "n\n");
    assert_eq!(outcome.code, 2, "{}", outcome.stdout);
    assert!(outcome.stdout.contains(question), "{}", outcome.stdout);
    assert!(outcome.stdout.contains("Nothing was sent."));

    let done = ("200 OK", r#"{"moved":["7"],"left":[]}"#);
    let server = Server::new(&[done]);
    let outcome = run_in_terminal(EXAMPLE, &server.address, &travel, "y\n");
    assert_eq!(outcome.code, 0, "{}", outcome.stdout);
    assert!(outcome.stdout.contains(question), "{}", outcome.stdout);
    server.requests();

    // Nobody could read the question, so a yes doesn't count.
    let unseen = [&travel[..], &["2>/dev/null"]].concat();
    let outcome = run_in_terminal(EXAMPLE, "http://127.0.0.1:9", &unseen, "y\n");
    assert_eq!(outcome.code, 2, "{}", outcome.stdout);

    // Without the field nobody is asked.
    let server = Server::new(&[done]);
    let travel = ["pets", "travel", "--to", "moon", "--yes"];
    let outcome = run_in_terminal(EXAMPLE, &server.address, &travel, "");
    assert_eq!(outcome.code, 0, "{}", outcome.stdout);
    assert!(!outcome.stdout.contains("Go on?"), "{}", outcome.stdout);
    server.requests();
}

/// In a patch, a field that isn't there keeps the value it had, and that can do harm.
#[test]
fn a_question_has_every_field_that_needs_a_person() {
    for (arguments, fields) in [
        (&["--sell", "--tear-down"][..], "--sell and --tear-down"),
        (&["--sell=false", "--tear-down"], "--tear-down"),
        (&["--sell=false"], "--tear-down"),
        (&[], "--sell and --tear-down"),
    ] {
        let all = [&["pets", "home", "--yes"], arguments].concat();
        let outcome = run(EXAMPLE, "http://127.0.0.1:9", &all, "");
        assert_eq!(outcome.code, 2, "{all:?}");
        let start = format!("pets home may be impossible to undo, because of {fields}. A person");
        assert!(outcome.stderr.starts_with(&start), "{}", outcome.stderr);
    }
    let server = Server::new(&[("200 OK", "")]);
    let harmless = ["pets", "home", "--sell=false", "--tear-down=false"];
    let outcome = run(EXAMPLE, &server.address, &harmless, "");
    assert_eq!(outcome.code, 0, "{}", outcome.stderr);
    server.requests();
}

#[test]
fn a_body_of_fields_has_to_be_an_object() {
    for input in [
        r#"["park",true]"#,
        r#"["moon",false]"#,
        "[]",
        r#""park""#,
        "null",
    ] {
        for arguments in [&[][..], &["--yes"], &["--yes", "--to", "park"]] {
            let all = [&["pets", "travel", "--input", "-"], arguments].concat();
            let outcome = run(EXAMPLE, "http://127.0.0.1:9", &all, input);
            assert_eq!(outcome.code, 2, "{input} {all:?}");
            assert_eq!(outcome.stderr, "The input has to be a JSON object\n");
        }
    }
}

#[test]
fn help_says_what_needs_a_person() {
    let help = run(EXAMPLE, "", &["pets", "travel", "--help"], "").stdout;
    let help = help.split_whitespace().collect::<Vec<_>>().join(" ");
    for sentence in [
        "Unless this is false, a person has to confirm it in a terminal, and --yes doesn't count.",
        "Go on without a question, except the one about --for-good",
    ] {
        assert!(help.contains(sentence), "{help}");
    }
}

#[test]
fn a_list_of_what_failed_ends_with_1_after_the_answer() {
    let server = Server::new(&[("200 OK", r#"{"moved":["1"],"left":["2","3"]}"#)]);
    let travel = ["pets", "travel", "--to", "park"];
    let outcome = run(EXAMPLE, &server.address, &travel, "");
    assert_eq!(outcome.code, 1);
    assert_eq!(outcome.stdout, "moved:\n  - 1\nleft:\n  - 2\n  - 3\n");
    assert_eq!(outcome.stderr, "Not everything was done: left has 2\n");
    server.requests();

    // Another answer has the same list without a mark, and a marked one of its own.
    for (answer, code, stderr) in [
        (r#"{"left":["2"],"lost":[]}"#, 0, ""),
        (
            r#"{"left":[],"lost":["3"]}"#,
            1,
            "Not everything was done: lost has 1\n",
        ),
    ] {
        let server = Server::new(&[("202 Accepted", answer)]);
        let outcome = run(EXAMPLE, &server.address, &travel, "");
        assert_eq!((outcome.code, outcome.stderr.as_str()), (code, stderr));
        server.requests();
    }
}

#[test]
fn a_whole_answer_can_be_a_list_of_what_failed_or_a_time() {
    let groom = ["pets", "groom"];
    let server = Server::new(&[("200 OK", "[]"), ("200 OK", r#"["Al"]"#)]);
    let outcome = run(EXAMPLE, &server.address, &groom, "");
    assert_eq!((outcome.code, outcome.stdout.as_str()), (0, ""));
    let outcome = run(EXAMPLE, &server.address, &groom, "");
    assert_eq!((outcome.code, outcome.stdout.as_str()), (1, "Al\n"));
    let reason = "Not everything was done: scared has 1\n";
    assert_eq!(outcome.stderr, reason);
    server.requests();

    let server = Server::new(&[("200 OK", "1766484000"), ("200 OK", "1766484000")]);
    let closing = ["pets", "closing"];
    let outcome = run(EXAMPLE, &server.address, &closing, "");
    assert_eq!(outcome.stdout, "2025-12-23T10:00:00Z\n");
    let json = [&closing[..], &["--json"]].concat();
    let outcome = run(EXAMPLE, &server.address, &json, "");
    assert_eq!(outcome.stdout, "1766484000\n");
    server.requests();
}

#[test]
fn a_refusal_shows_a_date_and_its_json_the_number() {
    let answer = (
        "409 Conflict",
        r#"{"message":"Al rests","details":{"until":1766484000}}"#,
    );
    let server = Server::new(&[answer, answer]);
    let sentence = "Al rests\n  until: 2025-12-23T10:00:00Z\n";
    for (mode, stdout) in [
        (&[][..], String::new()),
        (&["--json"], format!("{}\n", answer.1)),
    ] {
        let groom = [&["pets", "groom"], mode].concat();
        let outcome = run(EXAMPLE, &server.address, &groom, "");
        assert_eq!((outcome.code, outcome.stdout), (1, stdout));
        assert_eq!(outcome.stderr, sentence);
    }
    server.requests();
}

#[test]
fn a_page_with_failures_is_the_last_and_shows_them() {
    let server = Server::new(&[
        ("200 OK", r#"{"items":["1"],"unread":[],"next":"2"}"#),
        ("200 OK", r#"{"items":["2"],"unread":["3","4"],"next":"3"}"#),
    ]);
    let outcome = run(EXAMPLE, &server.address, &["pets", "checkups"], "");
    assert_eq!(outcome.code, 1);
    assert_eq!(outcome.stdout, "1\n2\n\nunread:\n  - 3\n  - 4\nnext: 3\n");
    assert_eq!(outcome.stderr, "Not everything was done: unread has 2\n");
    server.requests();
}

#[test]
fn an_answer_that_says_it_failed_shows_why_and_ends_with_an_error() {
    let refused = r#"{"canWalk":false,"walkError":"A sore paw"}"#;
    for (command, answer, code, stdout, stderr) in [
        (
            "check",
            refused,
            1,
            "canWalk: false\nwalkError: A sore paw\n",
            "Not everything was done: canWalk is false\n",
        ),
        ("check", r#"{"canWalk":true}"#, 0, "canWalk: true\n", ""),
        (
            "check",
            r#"{"canWalk":true,"canSwim":false}"#,
            1,
            "canWalk: true\ncanSwim: false\n",
            "Not everything was done: canSwim is false\n",
        ),
        (
            "check",
            r#"{"canWalk":true,"speed":0.0}"#,
            1,
            "canWalk: true\nspeed: 0.0\n",
            "Not everything was done: speed is 0.0\n",
        ),
        (
            "check",
            r#"{"canWalk":true,"speed":1.0}"#,
            0,
            "canWalk: true\nspeed: 1.0\n",
            "",
        ),
        ("health", r#"{"state":"Fit"}"#, 0, "state: Fit\n", ""),
        (
            "health",
            r#"{"state":"Ill","advice":"Rest"}"#,
            1,
            "state: Ill\nadvice: Rest\n",
            "Not everything was done: state is Ill\n",
        ),
    ] {
        let server = Server::new(&[("200 OK", answer), ("200 OK", answer)]);
        let outcome = run(EXAMPLE, &server.address, &["pets", command], "");
        assert_eq!((outcome.code, outcome.stdout.as_str()), (code, stdout));
        assert_eq!(outcome.stderr, stderr);
        let json = ["pets", command, "--json"];
        let outcome = run(EXAMPLE, &server.address, &json, "");
        assert_eq!(
            (outcome.code, outcome.stdout),
            (code, format!("{answer}\n"))
        );
        server.requests();
    }
}

#[test]
fn a_number_is_harmless_only_when_every_digit_is_that_of_the_contract() {
    for (arguments, is_harmless) in [
        (&["--force", "0"][..], true),
        (&["--force", "0.0"], true),
        (&["--force", "0.5"], false),
        (&["--budget", "9007199254740993"], true),
        (&["--budget", "9007199254740992"], false),
    ] {
        let all = [&["pets", "groom"], arguments].concat();
        if is_harmless {
            let server = Server::new(&[("200 OK", "[]")]);
            let outcome = run(EXAMPLE, &server.address, &all, "");
            assert_eq!(outcome.code, 0, "{all:?}: {}", outcome.stderr);
            server.requests();
        } else {
            let outcome = run(EXAMPLE, "http://127.0.0.1:9", &all, "");
            assert_eq!(outcome.code, 2, "{all:?}: {}", outcome.stderr);
        }
    }
}

#[test]
fn help_names_every_permission() {
    let help = run(EXAMPLE, "", &["pets", "travel", "--help"], "").stdout;
    let sentence = "Needs the permissions pets:read, pets:write and pets:move.";
    assert!(help.contains(sentence), "{help}");
}
