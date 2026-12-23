//! The written types of both contracts, and a way to send JSON through each one.

#[path = "../../../build/example/rust/mod.rs"]
pub mod example;
#[path = "../../../build/remit/rust/mod.rs"]
pub mod remit;

#[path = "../../../build/example/samples.rs"]
pub mod example_samples;
#[path = "../../../build/remit/samples.rs"]
pub mod remit_samples;

/// Reads JSON as `T` and gives back what `T` writes.
pub fn through<T>(json: &str) -> serde_json::Result<serde_json::Value>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    let value: T = serde_json::from_str(json)?;
    serde_json::from_str(&serde_json::to_string(&value)?)
}
