# FORMAL-01/02 — exact allocation of money

The production implementation remains in `crates/fire-core/src/money.rs`.
Lean 4 is a CI-only development tool; no web, database, Docker or Rust
dependency changes are required.

## Contract

Inputs are a signed integer number of minor units (two decimal places)
and an ordered list of positive basis-point shares totalling 10000.
Production additionally limits participant count to 100 and checks
currency, Decimal representability, and the per-input amount bound.

For each magnitude, compute the exact weighted numerator, its floor
and remainder. Award the remaining units in descending remainder order,
with ascending original index as tie-breaker, then restore the sign.
The independent Lean model uses insertion sorting instead of the Rust
implementation's unstable sort with an explicit index key.

## Evidence and limits

- `allocate_conserves`: exact conservation of the unsigned total for
  every list of natural weights summing to 10000.
- `allocate_error`: each output differs from its stored exact weighted
  numerator divided by 10000 by strictly less than one minor unit.
- `sign_symmetry`: negating an output magnitude is symmetric.
- Ranking, index permutation, signed-list conservation, and machine
  integer/Decimal arithmetic safety are not yet formal theorems.
  The executable oracle compares actual participant-by-participant
  signed Rust outputs on 560 deterministic cases, including zero,
  ties, extreme shares, 100 participants and the input amount boundary.
- The model uses unbounded mathematical integers, not a proof of
  equivalence to all possible Rust executions. Aeneas feasibility and
  overflow bounds are subsequent work.

## Acceptance

The reusable GitHub Actions workflow installs a fixed Lean 4 version,
compiles the proof with warnings treated as errors, checks reported
axioms for incomplete proofs, executes the Lean fixture generator and
requires the independent Rust comparison. It is included in the existing
required CI aggregate. The compiler and comparison must succeed before
the pilot is accepted. No claim of successful execution is made until
CI logs are available.

Local reproduction (from the repository root, with elan installed):

```sh
cd formal
lean -o Allocation.olean Allocation.lean
LEAN_PATH="$PWD" lean --run Fixtures.lean > /tmp/fire-formal.tsv
cd ..
FIRE_FORMAL_FIXTURES=/tmp/fire-formal.tsv cargo test --locked -p fire-core --test formal_allocation -- --ignored --nocapture
```
