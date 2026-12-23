use samples::{example_samples, remit_samples};
use serde_json::Value;

type Send = fn(&str, &str) -> serde_json::Result<Value>;

/// Every sample of a file has to come out of its type as it went in.
fn sweep(contract: &str, file: &str, send: Send) {
    let path = format!(
        "{}/../../build/{contract}/{file}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(path).unwrap();
    let samples: Vec<(String, String)> = serde_json::from_str(&text).unwrap();
    let faults: Vec<String> = samples
        .iter()
        .filter_map(|(schema, json)| match send(schema, json) {
            Err(error) => Some(format!("{schema} refused {json}: {error}")),
            Ok(value) if value != serde_json::from_str::<Value>(json).unwrap() => {
                Some(format!("{schema} changed {json} to {value}"))
            }
            Ok(_) => None,
        })
        .collect();
    println!(
        "{contract} {file}: {} of {} samples unchanged",
        samples.len() - faults.len(),
        samples.len()
    );
    assert!(!samples.is_empty());
    assert!(faults.is_empty(), "{}", faults.join("\n"));
}

#[test]
fn example_samples_come_out_unchanged() {
    sweep("example", "known", example_samples::send);
}

#[test]
fn example_values_from_a_newer_server_come_out_unchanged() {
    sweep("example", "newer", example_samples::send);
}

#[test]
fn remit_samples_come_out_unchanged() {
    sweep("remit", "known", remit_samples::send);
}

#[test]
fn remit_values_from_a_newer_server_come_out_unchanged() {
    sweep("remit", "newer", remit_samples::send);
}
