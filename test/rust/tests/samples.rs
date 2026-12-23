use samples::{example_samples, remit_samples, Outcome};
use serde_json::Value;

type Send = fn(&str, &str) -> serde_json::Result<Outcome>;

/// Every sample has to come out of its type as it went in. An unknown value does so
/// too, so a sample of the contract may hold none, and one of a newer server has to.
fn sweep(contract: &str, file: &str, send: Send) {
    let path = format!(
        "{}/../../build/{contract}/{file}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(path).unwrap();
    let samples: Vec<(String, String)> = serde_json::from_str(&text).unwrap();
    let faults: Vec<String> = samples
        .iter()
        .filter_map(|(schema, json)| {
            let fault = match send(schema, json) {
                Err(error) => format!("refused: {error}"),
                Ok(outcome) if outcome.json != serde_json::from_str::<Value>(json).unwrap() => {
                    format!("changed to {}", outcome.json)
                }
                Ok(outcome) if outcome.has_unknown != (file == "newer") => {
                    format!("holds an unknown value: {}", outcome.has_unknown)
                }
                Ok(_) => return None,
            };
            Some(format!("{schema} {json} {fault}"))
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
