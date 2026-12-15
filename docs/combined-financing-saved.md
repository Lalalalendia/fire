# CFIN-09B: immutable calculation snapshots

The preview returns a SHA-256 token over the exact normalized calculation
inputs, typed request and complete server result (including reconciliation,
source revisions, group composition and asset valuations). Save accepts
only a typed request and the token, never a client-supplied result. It
recomputes within a consistent database read snapshot and rejects stale
or different assumptions with conflict. The saved row records that
observed calculation, not a promise that sources remain unchanged after
the read. Both historical and current explicitly selected group revisions
can be saved; group changes cannot rewrite the FK-pinned report.

Append-only calculation revisions are serialized under the situation lock,
with optimistic revision checks, bounded rows and bytes. List metadata,
retrieve exact versions and export with the existing account export.
No loan, valuation, cash movement or plan is created or modified.
The browser can save the last successful baseline, amendment or refinance
calculation, append a new version, and reopen an immutable prior version.
The result clearly identifies a saved snapshot, not fresh balances.

Tests use exact existing multi-contract refinance data and deliberately
alter assumptions/valuation after preview; verify conflicts, immutable
history, account isolation, unchanged financial records, and desktop/mobile
save and reopen. Required CI and visual acceptance remain release gates.
