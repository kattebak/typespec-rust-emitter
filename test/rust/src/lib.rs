//! The written types of both contracts, and a way to send JSON through each one.

#[path = "../../../build/example/rust/mod.rs"]
pub mod example;
#[path = "../../../build/remit/rust/mod.rs"]
pub mod remit;

#[rustfmt::skip]
#[path = "../../../build/example/samples.rs"]
pub mod example_samples;
#[rustfmt::skip]
#[path = "../../../build/remit/samples.rs"]
pub mod remit_samples;

/// What the type of a schema made of a sample.
pub struct Outcome {
    pub json: serde_json::Value,
    pub is_unknown: bool,
}

/// Reads JSON as `T` and writes it again.
pub fn through<T>(json: &str, is_unknown: fn(&T) -> bool) -> serde_json::Result<Outcome>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    let value: T = serde_json::from_str(json)?;
    Ok(Outcome {
        json: serde_json::from_str(&serde_json::to_string(&value)?)?,
        is_unknown: is_unknown(&value),
    })
}
