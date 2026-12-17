//! JSONB returns decimal notation, including for tiny effective rates.
//! Re-reading a persisted report must preserve the original binary64 values.

use serde_json::{Value, json};

#[test]
fn persisted_rate_numbers_round_trip_without_changing_bits() {
    for (postgres_number, expected) in [
        ("27.473750525797286", 27.473750525797286_f64),
        (
            "-0.00000000000022204460492505128",
            -2.2204460492505128e-13_f64,
        ),
        ("0.0000000000000001", 1e-16_f64),
        ("0", 0.0_f64),
    ] {
        let preview = json!({"annual_percent":expected});
        let stored: Value =
            serde_json::from_str(&format!(r#"{{"annual_percent":{postgres_number}}}"#))
                .unwrap();
        assert_eq!(
            stored["annual_percent"].as_f64().unwrap().to_bits(),
            expected.to_bits(),
            "PostgreSQL decimal {postgres_number}"
        );
        // A JSONB integer zero and a floating zero have the same rate but
        // different JSON Number representations. Compare their numeric bits.
        if expected != 0.0 {
            assert_eq!(stored, preview);
        }
        let encoded = serde_json::to_vec(&stored).unwrap();
        let reread: Value = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(reread, stored);
    }
}
