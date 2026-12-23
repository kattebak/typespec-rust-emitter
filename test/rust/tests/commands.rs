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
        "{\"items\": [ {\"new\":1.0} ],\n \"continuationToken\":\"p&2\"}",
        r#"{"items":[],"added":"later"}"#,
    ];
    let server = Server::new(&[
        (
            "200 OK",
            "{\"items\": [ {\"new\":1.0} ],\n \"continuationToken\":\"p&2\"}",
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
fn an_answer_the_types_refuse_is_only_shown_unchanged() {
    let answer = (
        "200 OK\r\nx-correlation-id: c-42",
        r#"{"items":[{"labelId":"l"}]}"#,
    );
    let server = Server::new(&[answer, answer]);
    let outcome = run(REMIT, &server.address, &["labels", "list", ID], "");
    assert_eq!((outcome.code, outcome.stdout.as_str()), (1, ""));
    let trace = "(operation LabelOperations_listLabels, correlation id c-42)\n";
    assert!(outcome.stderr.ends_with(trace), "{}", outcome.stderr);
    let outcome = run(
        REMIT,
        &server.address,
        &["labels", "list", ID, "--json"],
        "",
    );
    assert_eq!(
        (outcome.code, outcome.stdout),
        (0, format!("{}\n", answer.1))
    );
    server.requests();
}

#[test]
fn arguments_become_the_body_and_replace_that_of_a_file() {
    let server = Server::new(&[("204 No Content", ""), ("204 No Content", "")]);
    let create = ["labels", "create", ID, "--json"];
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
    let server = Server::new(&[("204 No Content", ""), ("204 No Content", "")]);
    let send = |arguments: &[&str]| {
        let outcome = run(
            REMIT,
            &server.address,
            &[arguments, &["--json"]].concat(),
            "hush\n",
        );
        assert_eq!(outcome.stderr, "");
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
    refuse(&too_many, "", "--message-ids takes at most 100 values");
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
    refuse(&["people", "sign-out", ".."], "", "userId can't be \"..\"");
    refuse(
        &["labels", "delete", ID, ID],
        "",
        "labels delete can't be undone. Add --yes",
    );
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
fn a_reader_that_stops_early_is_no_error() {
    let server = Server::new(&[
        ("200 OK", r#"{"items":[],"continuationToken":"2"}"#),
        ("200 OK", "{}"),
    ]);
    let mut child = Command::new(REMIT)
        .args(["labels", "list", ID, "--json"])
        .env("SERVER", &server.address)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    drop(child.stdout.take());
    let output = child.wait_with_output().unwrap();
    assert_eq!(String::from_utf8(output.stderr).unwrap(), "");
    assert!(output.status.success());
}
