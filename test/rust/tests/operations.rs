use samples::remit::commands::COMMANDS;
use samples::remit::http::{Call, Place};
use serde_json::Value;
use std::collections::BTreeSet;

/// One line for each operation: how it is called, and what it can answer.
fn describe(call: &Call) -> String {
    let parameter = |place: Place, name: &str| match place {
        Place::Path => format!("path {name}"),
        Place::Query => format!("query {name}"),
        Place::JoinedQuery => format!("query {name}, joined"),
        Place::Header => format!("header {name}"),
    };
    let parameters: BTreeSet<_> = call
        .parameters
        .iter()
        .map(|found| parameter(found.place, found.name))
        .collect();
    let body = call.body.map(|(_, content_type)| content_type);
    let Call {
        operation,
        method,
        path,
        answers,
        ..
    } = call;
    let answers: BTreeSet<_> = answers
        .iter()
        .map(|form| (form.statuses.0, form.content_types.to_vec()))
        .collect();
    format!("{operation} {method} {path} {parameters:?} {body:?} {answers:?}")
}

/// The same line from the document that TypeSpec's own emitter wrote.
fn describe_openapi(path: &str, method: &str, operation: &Value) -> String {
    let empty = Vec::new();
    let parameters: BTreeSet<_> = operation["parameters"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|found| {
            let place = found["in"].as_str().unwrap();
            let joined = if found["explode"] == false {
                ", joined"
            } else {
                ""
            };
            format!("{place} {}{joined}", found["name"].as_str().unwrap())
        })
        .collect();
    let content = operation["requestBody"]["content"].as_object();
    let body = content.map(|content| content.keys().next().unwrap().as_str());
    let id = operation["operationId"].as_str().unwrap();
    let method = method.to_uppercase();
    let responses = operation["responses"].as_object().unwrap();
    let answers: BTreeSet<(u16, Vec<&str>)> = responses
        .iter()
        .map(|(status, answer)| {
            let content = answer["content"].as_object().into_iter().flatten();
            let types = content.map(|(name, _)| name.split(';').next().unwrap());
            (status.parse().unwrap(), types.collect())
        })
        .collect();
    format!("{id} {method} {path} {parameters:?} {body:?} {answers:?}")
}

#[test]
fn every_operation_is_a_command_that_calls_what_openapi_says() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../build/remit/openapi.json"
    );
    let text = std::fs::read_to_string(path).unwrap();
    let document: Value = serde_json::from_str(&text).unwrap();
    let paths = document["paths"].as_object().unwrap();
    let expected: BTreeSet<_> = paths
        .iter()
        .flat_map(|(path, methods)| {
            let methods = methods.as_object().unwrap().iter();
            methods.map(move |(method, operation)| describe_openapi(path, method, operation))
        })
        .collect();
    let found: BTreeSet<_> = COMMANDS
        .iter()
        .map(|command| describe(command.call))
        .collect();
    println!(
        "remit: {} operations are {} commands",
        expected.len(),
        found.len()
    );
    assert_eq!(found, expected);
}
