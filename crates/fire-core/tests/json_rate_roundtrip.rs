//! JSONB returns decimal notation, including for tiny effective rates.
//! Re-reading a persisted report must preserve the original binary64 values.

use serde_json::{Value, json};

fn check_rate(postgres_number: &str, expected: f64) {
    let raw = format!(r#"{{"annual_percent":{postgres_number}}}"#);
    let stored: Value = serde_json::from_str(&raw).unwrap();
    let preview = json!({"annual_percent":expected});
    let bits = stored["annual_percent"].as_f64().unwrap().to_bits();
    assert_eq!(bits, expected.to_bits(), "{postgres_number}");
    assert_eq!(stored, preview);
    let encoded = serde_json::to_vec(&stored).unwrap();
    let reread: Value = serde_json::from_slice(&encoded).unwrap();
    assert_eq!(reread, stored);
}

#[test]
fn persisted_rate_numbers_round_trip_without_changing_bits() {
    check_rate("27.473750525797286", 27.473750525797286);
    check_rate("-0.00000000000022204460492505128", -2.2204460492505128e-13);
    check_rate("0.0000000000000001", 1e-16);
    check_rate("0.0", 0.0);
}
