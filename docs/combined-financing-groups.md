# CFIN groups and read-only previews

Group versions reference an exact existing SITUATION composition revision
and selected financial object IDs. The relational foreign keys forbid
foreign/out-of-scope members and duplicate IDs. Group definitions are
append-only, updated optimistically under the situation row lock; groups
can be archived and historical revisions read. Group membership is an
analytical selection: it does not truncate a loan's lifetime at the
situation membership date. Those membership dates are returned to the
client. Source settings and names are current, not historically versioned.
Fees are explicit dated assumptions, with a completeness flag; absent
fees are not declared to be zero actual fees. Export contains both tables.

The first version supports own dated loans and mortgages only; distributed
bank aliases are rejected. Linked property/portfolio references are
reported with available same-date valuations (not a synthetic price).
Each preview reads one repeatable-read snapshot and uses the existing
loan engine; modeled principal is compared with same-date stored principal
valuation, not falsely labeled bank-confirmed payment history. Missing or
mismatched valuations are visible. Unknown origination basis is treated
as a statement opening, not an actual draw. Alternative dated rate
changes and prepayments modify cloned inputs and must preserve opening
position and past model events. Preview never writes a financial object,
plan, operation or valuation; it is not applied to situation liquidity.

The cabinet can create/update/archive groups, open any version, choose the
calculation date, inspect exact per-contract or daily/ISO-week/month/year
rows (50 per page), and view projected balance, payments and weighted
rate graphs. The period buckets include months/weeks/years with events
and the selected as-of point; they are not fabricated cash transactions.
Known dated fee assumptions are editable. A simple alternative editor
adds future prepayments and rate changes without modifying the source.
If all selected assets have same-date full-ownership values and the
whole group's debt and assets are in a single currency, show analytical
debt/value and equity; no claim of legal collateral. Otherwise omit the
ratio. The result is not yet a saved immutable scenario and is not
applied to the SITUATION liquidity plan. Actual payment reconciliation,
refinancing chains, automatic reallocation of freed payments, and other
debt product adapters are subsequent packages.
