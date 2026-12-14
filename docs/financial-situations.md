# Financial situations (SIT-01/02)

A situation is a private, versioned financial composition in one FIRE
profile. It groups existing financial objects (including nested margin
objects), local directory people and distributed loan records. People
are financial participants, not required site users. Sharing a
distributed loan remains optional and does not share the situation.

The situation itself holds no duplicated financial settings, valuations,
cash or debts. References can occur in multiple situations. Membership
is unique per (kind, id) within a revision. Up to 128 references are
supported per revision. Each has an inclusive valid_from and optional
exclusive valid_until. Both must respect the situation's starts_on.
One continuous participation interval per record is supported in this
initial version; a new situation revision may change that interval.
Archived products and people remain referable for historical purposes.
The catalog and member display use current source names, archive status,
revisions and links, not historical source settings.

SIT-01/02 only determines composition on a selected calendar date.
It does not calculate the financial balance, claim value or liquidity.
In particular, a bank object and its distributed loan, or a portfolio
and its margin debt, can appear in the same composition. The future
consolidation engine must identify the underlying obligation once.
Membership dates are not dates of financial operations.

## API

- GET /api/v1/cabinet/situations?after=UUID: paginated current definitions.
- POST /api/v1/cabinet/situations: {id, definition}.
- GET /api/v1/cabinet/situations/{id}?on=YYYY-MM-DD: current composition.
- POST /api/v1/cabinet/situations/{id}: {revision, definition}.
- GET /api/v1/cabinet/situations/{id}/revisions?after=number.
- GET /api/v1/cabinet/situations/{id}/revisions/{revision}?on=YYYY-MM-DD.
- GET /api/v1/cabinet/situation-catalog?kind=object|person|distributed_loan&after=UUID.

Definition fields: label, description (optional, at most 2000 characters),
starts_on, archived (optional), members. Member fields: kind, id,
valid_from, valid_until (optional/null). The server assigns revisions;
updates must specify the current revision, serialized under a row lock.
Writes append a complete new definition; previous versions are retained.
The default viewing date is current UTC date. All routes require the
owner's session; writes require the existing same-origin protection.
Generated typed foreign keys enforce that every reference belongs to
the same profile; invalid batches roll back atomically. Export includes
situations, revisions and member references, without derived FK columns.

The cabinet tab supports create, edit, archive, choose existing records,
select a viewing date and read prior revisions. To create a missing
financial product or local person, use the existing corresponding
cabinet section, then return to the situation. No new profile or
invitation is needed. There are no situation-level sharing permissions.

## Next stages

SIT-05: consolidate assets, liabilities, receivables and cash with
deduplication and data quality flags, separating legal versus economic
ownership. SIT-06: cash flow and liquidity. SIT-07: isolated scenario
branches, no writes to actual history. SIT-08: risk stress tests.
SIT-09: visual relationship graph. SIT-10: independent end-to-end
acceptance, including distributed loan and refinance integration.

## Economic relationships (SIT-03)

Each situation definition also has an optional links array. A link is a
directed relationship between two existing members of the SAME revision,
identified by kind and UUID. Fields: id (stable client-generated UUID),
kind, from_kind, from_id, to_kind, to_id, valid_from, valid_until
(optional/null), note (optional, up to 500 characters). At most 256 links
per revision; a relationship tuple and a link ID may occur only once.
Dates are half-open, and the interval must be contained in both member
intervals. Missing members, incompatible roles, self-links and duplicates
reject the complete write. Composition and links are saved atomically.

Supported relations:
- collateral: property, portfolio, cash, deposit or savings -> bank debt.
- finances: debt, liquid source, person, income or other -> product,
  person or distributed loan.
- allocates_to: distributed loan -> person actually recorded in that
  loan's participant table.
- repays: liquid source, person, income, other or distributed loan ->
  bank debt or distributed loan.
- transfer: cash-bearing objects or people -> cash-bearing objects or people.
- refinances: bank debt -> another bank debt.

The direction for refinances is new source -> old obligation. These are
declared relations, not evidence that a pledge, payment or refinance
has been executed. Underlying bank and distributed-loan contracts remain
the authority for balances and actual transactions. No sums, rates,
fees or actual money movements are derived from links alone. Cycles
are allowed: e.g. a loan finances a recipient and their payments service
the loan. The future event layer must distinguish an actual cash transfer
from its descriptive relationships to avoid counting the same flow twice.

Create without links means an empty relationship set. Update without
links (or with null) inherits the previous set and validates it against
the new composition. Explicit [] removes all links from the new version.
Existing historical revisions remain unchanged. Viewing date affects
active_on_date flags, not source balances. Export includes the complete
history of links. The cabinet editor offers directed endpoints selected
from the current membership, date boundaries and notes; historical
versions show the same relationships read-only. Source names remain live.

No automatic execution or situation balance is implemented in SIT-03.

## Unified situation timeline (SIT-04)

GET /api/v1/cabinet/situations/{id}/timeline?revision=N&from=YYYY-MM-DD&through=YYYY-MM-DD
returns a chronological projection over the selected composition revision.
Range is inclusive, at most 3660 days; optional category selects ledger,
recorded, planned, snapshot, contract, structure or evidence. Pages have
up to 100 rows and next_cursor={date,key}; pass both after_date and
after_key to fetch the next page. Sort by date and unique deterministic
source key (C collation); same-day order is not intraday execution order.
Each page reads one repeatable-read transaction. Across requests source
records can change, so restart the timeline after financial edits.

Sources:
- Ledger operations discovered by explicit object movements, cash account
  bindings, portfolio postings and legacy links, reversals, savings
  interest classifications, and matched product/account plans. The
  operation UUID is the identity: exactly one row regardless of how
  many selected objects reference it. Preserve all balanced entries,
  associated member IDs and portfolio trade metadata.
- Planned movements deduplicated by plan UUID, with current remaining
  amount. No plan is a confirmed payment simply because its date passed.
- Portfolio input trades and marks, with input revision and index.
  A trade with an included explicitly linked ledger operation is not
  duplicated. A linked trade whose operation is outside the projection
  is evidence; unlinked trades through input.as_of are recorded in the
  product, not ledger postings; later trades are planned.
- Object valuation and dated ownership, opening balance, recorded or
  planned extra loan payments, rate changes, manual minimum payments,
  margin balance and tariff observations. Initial principal is a
  balance snapshot, not an asserted cash disbursement. Ordinary loan
  model events overlapping an included distributed bank contract are
  marked related_distributed_contract rather than arbitrarily equated.
- Distributed loan opening and saved balance, recorded receipts/refunds,
  bank payment allocations (owner advances and current revision's
  explicit statement matches nested as evidence), personal reimbursement,
  paid internal interest, rate changes, refinance and latest contribution
  schedule. Receipts and subsequent bank allocation are distinct stages,
  not additive income. Refinancing is a contract replacement, not a
  cash-funded advance. Only selected distributed records are expanded.
- Structural membership and link start/end dates.

Financial events belong to the selected product's membership interval;
people alone do not bring in unrelated account activity. A selected
distributed loan carries its complete participant allocation, even if a
person is not separately listed. Structural end events are visible at the
exclusive boundary itself. Full journal entries may reference other
accounts in the same owner's profile for reconciliation. No cross-profile
access, writes or automatic posting.

Response identifies source, source_id, source_revision (when available),
kind, category, date, key, label and structured data, current_revision,
source_history=current_sources and additive=false. Money amounts are
not summed by the timeline: ledger, product records, cash receipt,
allocation and snapshots can describe overlapping economics. Explicit
shared identifiers are deduplicated; no fuzzy date/amount matching or
fabricated reconciliation between unlinked sources. Historical composition
is preserved, but most underlying products currently keep only current
source data. This is not a historical as-known-on snapshot. No daily
interest events or automatically calculated annuity installments are
invented; configured schedules must be explicitly generated/recorded.
No independent standalone bank transaction import or tenant-paid bill
projection in this first package.

The cabinet shows date/category filters, paged event cards with monetary
details and expandable source data. Historical versions use the selected
membership revision and disclose live financial sources. Reading is
side-effect free. Tests combine linked portfolio trades, two references
to one journal operation, unlinked trade, margin, valuation boundaries,
distribution, statement evidence, planned contributions, refinancing,
pagination, history and profile isolation.



## Consolidated balance (SIT-05)

GET /api/v1/cabinet/situations/{id}/balance?revision=N&on=YYYY-MM-DD
[&person_id=UUID] calculates a read-only balance in the selected situation
revision, at a date between its start and the current UTC date. The owner
is the default perspective. Another person must be an active directory
member of this composition on that date; that person needs no FIRE user
account. Reads are scoped to the owner's profile and use repeatable read.

Per-currency totals (exact decimal, no automatic FX):
- cash: signed share of linked ledger cash account balances;
- assets: noncash asset values, assigned by effective economic shares;
- receivables: nominal claims on people, including bank-backed shares,
  unpaid personal advances and accrued internal interest;
- bank_debt: full legal bank liability of the selected contractual borrower;
- personal_debt: the selected participant's obligation to the borrower;
- held_liability: unused participant receipts still owed by the borrower;
- economic_bank_debt: the selected person's allocated bank share,
  informational only, NOT deducted again;
- net = cash + assets + receivables - bank_debt - personal_debt - held_liability.

This is a personal legal-liability perspective, not a sum of every
participant's balance or a market-valued net worth. Shared ordinary
assets and cash are allocated with the existing largest-remainder
algorithm. Ordinary contractual debt is not allocated away from the
legal debtor. An economic share alone does not establish a claim against
other people; use explicit distributed loan accounting for that. A nominal
receivable is not liquid or guaranteed collectible.

Only active product membership is included. Each cash account is counted
once by UUID, even if a portfolio and a cash object refer to it. Cash
ownership follows the linked cash card's effective shares if linked by
the date, otherwise the ledger person. A portfolio contributes valued
positions, not its gross historic trading flows. Brokerage cash requires
a linked account. Manual valuations use the latest observation at or
before the report date, or the later recorded opening balance. An ordinary
loan valuation is a user-entered debt balance, not an independently
confirmed payoff amount; scheduled instalments are not assumed paid.
Margin forecasts are not confirmed debt balances. The user must enter
a dated valuation. Income and expense objects have no independent asset
balance. Daily savings cash is taken from the ledger, not projected
uncredited interest. Missing values are excluded, never invented as zero.

For every active distributed loan, replay the dated prefix of the current
terms up to min(report date, saved as_of). Do not extend beyond saved
as_of. Private agreements remain the currently recorded agreements for
their lots. All recorded bank contracts that have started by the replay
cutoff are covered by the same distributed obligation: selected old and
successor bank objects are excluded from separate debt totals. This
prevents counting both the bank object and the distributed debt, including
after refinance. Same-date conflicting manual bank valuations are flagged.
The borrower's receivables sum each other participant's total obligation,
including the personal rate if present; for the participant it is a
personal debt, not a second legal bank debt. Unapplied cash is a borrower
liability and a participant receivable. It is not created as another cash
asset: there is no ledger account ID on those receipts. Any recorded cash
movement or bank payment in distributed terms is explicitly unsynchronized
with the ledger until a reconciliation workflow is added.

The report returns totals, source lines with gross/included amounts,
valuation dates, basis and relevant counterparty, warnings, excluded
duplicate/nonbalance sources, and complete (no detected warnings). A
missing linked margin debt, missing distributed contract, archived source,
stale observation, missing quote or unlinked account remains visible.
Complete does not mean independently verified, fully collectible, or
immune to changes in prices or interest. With warnings the UI says the
capital is a partial calculation based on known data. The report uses
current source records with a chosen composition revision, not immutable
as-known-on snapshots. No new financial transaction is performed.



## Scoped cash flow and liquidity (SIT-06A)

GET /api/v1/cabinet/situations/{id}/liquidity?revision=N&as_of=YYYY-MM-DD
&from=YYYY-MM-DD&through=YYYY-MM-DD[&person_id=UUID]

The history range is inclusive and at most 366 days before as_of; the
forecast extends at most 366 days after it. The fact date is not in the
future, and the history cannot precede the situation start. The
perspective and version authorization are shared with the balance
endpoint. All source reads take place in one repeatable-read transaction.

Unlike economic capital, this report uses only actual cash accounts
identified by active object bindings at as_of. Accounts are deduplicated
by UUID, must belong to the selected ledger person, and must not have
recorded shared ownership in the linked cash card. Other accounts are
listed as excluded rather than counted as spendable money. The account
set is fixed for the history and projection: historical rows describe
these same accounts, not the changing composition at each historical
date. Future membership changes are reported and not applied. Current
source bindings and records are used, not as-known-on historical copies.

Actual: aggregate posted cash legs by operation UUID and currency, then
by date. Gross inflows and outflows remain visible. Offset is the amount
of opposing selected cash legs in the same operation and currency,
not proof of a particular type of transfer. Net is inflow minus outflow.
These are movements across a cash boundary, not profit or income.
Unlinked product records, security values, bank debt and nominal claims
do not create cash. Future-dated ledger postings are not included.

Projection: start from posted cash through as_of. Read outstanding plans
on selected accounts due through the horizon, once per plan ID, deducting
only matched operations dated on or before as_of. Fully matched plans
are omitted. Unpaid outflows due before as_of are brought forward to the
fact date. Past-due inflows are listed but not assumed collectible.
Expected path includes remaining positive plans due on/after as_of;
downside path excludes ALL expected inflows. Both include identical
outflows, and the existing cash-flow core checks obligations before
receipts on the same day. No probability is assigned to the paths.
Per-account and per-currency opening, closing, minimum, first deficit
date and first below-reserve date are reported. Currency totals are a
pooled diagnostic only; positive cash elsewhere does not automatically
fund an account shortfall. No automatic FX or account transfers.

Unused participant money of the selected borrower is taken from the
dated distributed-loan replay and used as a constant conservative
currency reserve. It is not invented as additional available cash and
not deducted from ledger balance twice. No specific account allocation
is implied. If actual receipt was outside these accounts, the reserve
may be conservative; a warning discloses the need for reconciliation.
It is not a forecast of the reserve's future release.

Explicit product plans on accounts outside the fixed contour, selected
bank products, distributed credits, future membership, future ledger
entries and excluded accounts produce coverage diagnostics. The model
does not invent repayment schedules, dividend amounts, margin calls,
participant receipts or savings-interest postings. Distributed
contribution plans are NOT automatically added to account plans:
the same expected receipt may already exist in the ledger calendar.
No automatic movement or bank/participant reconciliation is performed.
The report is conditional on the supplied plans; absence of a deficit
is not proof of solvency. Cash account ownership changes and future
product membership need separate modeling.

The UI offers fact/history/horizon dates and a participant selector;
currency and account projections, expandable actual and future dates,
unpaid plans and warnings. Tests include partially matched plans,
overdue receipts and payments, internal transfers, currency isolation,
same-day funding risk, shared accounts, reserve and read-only access.



## Explicit distributed cash reconciliation (SIT-06B)

The distributed calculation and the main journal remain separate
authorities. Record actual money only once in the journal; associate
the recorded distribution event with an existing borrower cash leg.
The four event kinds are receipt/refund (cash:<movement ID>),
ordinary bank payment (bank:<zero-based payment index>, principal
plus interest), and cash refinance fee (fee:<zero-based refinance
index>). Reimbursement of the owner's personal advance and payment
of private interest use previously received funds, not additional
external cash. The refinanced payoff and initial loan balance are not
asserted cash operations. The receipt or refund's ID is immutable
within the selected financial revision.

Owner-only API:
- GET /distributed-loans/{id}/cash-matches?revision=N&offset=0:
  100 event rows per page, total, matched and next_offset. Status
  matched, invalid or unmatched, with existing nonrevoked evidence.
- GET .../{id}/cash-candidates?revision=N&event_key=KEY: up to 100
  exact available journal legs, explicit truncated indicator.
- POST .../{id}/cash-matches: {revision,event_key,operation_id,account_id}.
- POST .../{id}/cash-matches/{match_id}/revoke: {revision}.

Confirmation requires the current immutable calculation revision,
the legal borrower's cash account, exact signed decimal amount,
currency and date, and an eligible nonreversed journal operation.
Opposing cash legs on the same borrower's other accounts, portfolio
trade postings/links and credited savings interest are excluded.
The user confirms economic identity; equal amounts do not cause
automatic matching. One leg can match only one event in a revision.
A loan row lock and a ledger operation lock serialize concurrent
confirmations across loans; a nonrevoked historical association
reserves that leg against use by another loan. The same loan may
reconfirm an unchanged leg in a new revision. Repeat confirmation of
the same active pair is idempotent. Explicitly revoke prior evidence
before attaching a different leg or reassigning it to a different
loan. Revocation can target historical revisions, is idempotent and
does not erase evidence. All writes retain the existing origin/session
checks. There is no ledger posting, financial revision change, split
or partial match. Confirmation cannot prove a bank actually settled
a payment; external bank statement confirmation remains independent.

Ledger rows may be corrected or removed. Evidence retains the original
date, signed amount, currency, account and operation IDs, and current
validity is checked against the live journal. Invalid or revoked links
are not counted. Historical evidence is not auto-carried to new
calculation revisions. Export includes all confirmations and revocations.

Balance and liquidity report for the legal borrower disclose count of
external events, valid matches, and valid matches in the exclusively
owned selected cash accounts. A valid match outside the boundary is
not available cash. Warnings persist for incomplete or out-of-scope
matches and on participant perspectives (borrower-side evidence is
not a participant-side posting). Held money remains a liability and
conservative reserve. Valid matches do not create an additional cash
asset or increase journal inflow; the actual ledger aggregation remains
the authority for cash. Timeline records continue to distinguish
financial-model events from posted operations; confirmed association
metadata is visible on the two representations, not an additive flow.

No future contribution is automatically linked to a calendar plan.
The borrower must still supply explicit account plans; future obligation
coverage and flexible scenario edits remain subsequent work.

## Alternative cash scenarios (SIT-07A)

POST /api/v1/cabinet/situations/{id}/scenario-preview
{revision,as_of,through,person_id?,baseline_token?,changes:[]}

This is a read-only conditional forecast, not an operation executor.
The first call with no changes returns the ordinary liquidity baseline
and its scenario.baseline_token, eligible accounts, unpaid plans and an
identical alternative. A nonempty comparison must supply that token.
The server hashes the scoped composition revision, current revision,
person/date/horizon, eligible cash balances, plans, fixed reserves and
coverage diagnostics. Recalculation reads the same inputs once in a
repeatable-read transaction; if they changed since baseline load,
the comparison fails with 409. This is a deterministic freshness check,
not a saved snapshot, secret or authorization credential. Current
sources are still used for historical compositions. Both alternatives
share the same opening balances and reserves.

Up to 100 changes are accepted:
- replace_plan: {kind,plan_id,due_on,remaining:{amount,currency}}.
  Replace the unpaid remainder and due date only, not the already
  executed amount; keep original account and direction.
- omit_plan: {kind,plan_id}. Hypothetical omission, not cancellation of
  a legal debt. No actual payment or obligation is deleted.
- add_flow: {kind,id,account_id,date,direction:"in"|"out",
  amount:{amount,currency},label}. New hypothetical external cash leg.
- transfer: {kind,id,from_account_id,to_account_id,date,amount,label}.
  Same-currency transfer between distinct eligible accounts. Both legs
  are modeled atomically, preserved in the no-external-inflows path
  and excluded from pooled external flows. No automatic FX, settlement
  or borrowing is assumed. The payer's negative balance is reported
  as a shortfall even if total cash stays positive. The usual
  conservative outflows-before-inflows rule applies on each account.

Every date must lie within the fact date and horizon (366 days max),
each change ID may be used once; original plans must belong to this
unpaid scoped baseline, amounts are positive exact currency decimals,
and accounts must be eligible sole-owned cash accounts. Input cannot
alter historical payments, accounts, membership or currencies. The
comparison includes baseline projection, alternative projection,
explicit alternative unpaid plans/transfers and assumption list.
Both expected and no-external-inflows paths preserve each account's
shortfall and currency's reserve diagnostic. No financial or scenario
record is saved; saved=false and contract_effects=false make this
explicit. The editor lives in the current situation view only and
clears on navigation or baseline change. No account credentials or
participant logins are required to model the directory member's scope.

The next packages must model the actual product economics (new loans,
rate changes, early repayments, asset purchases/sales with linked
cash legs) and persist versioned scenario assumptions without modifying
live records. SIT-07A deliberately does not pretend a hypothetical
cash receipt is a newly valued asset or funded debt, or that removing
a payment has discharged an obligation. Future scenario cash flow
coverage inherits all limitations of SIT-06.

## Hypothetical product economics (SIT-07B)

The scenario preview also accepts products (optional array, max 20).
The same baseline_token is required for any nonempty product array.
Each hypothetical product has a distinct UUID, label and eligible
cash account. Its generated plan UUIDs are deterministically derived
from that UUID and cannot overlap any baseline or manual scenario
change ID. Product events enter the same cash projection exactly once.

- new_loan: {kind,id,account_id,label,terms:{principal,annual_percent,
  issued_on,first_payment,months,kind?,day_count?,rate_changes?,
  prepayments?}}. Money objects carry amount and currency. A loan is
  newly issued on a hypothetical date within the scenario horizon.
  The existing dated loan calculator computes the complete contract,
  using the unadjusted default payment calendar, actual-days interest,
  annuity or equal principal, and interest-first prepayments. Rate
  changes and early payments must lie in the scenario horizon; max
  100 of each. Overpaying the outstanding principal plus interest
  is rejected. First payment may lie beyond the scenario horizon.
  Cash includes principal received, regular payments and early
  payments through horizon. Report separately principal outstanding,
  accrued unpaid interest and interest paid at horizon.
- asset_purchase: {kind,id,account_id,label,purchase_on,cost,
  horizon_value?,sale?:{date,proceeds}}. Either an explicit nonnegative
  horizon value (possibly zero), or a full sale within the horizon,
  never both. Sale cannot precede purchase. Price is all-in cost,
  proceeds are net positive cash after any assumed fees and taxes.
  A sold asset has zero remaining value. No tax/fee/market pricing
  estimates are invented.

The response reports generated product events, original assumptions,
individual product effects and currency-specific capital_effects.
Incremental product capital effect = generated signed cash flows +
assets held at horizon - outstanding principal - accrued unpaid
interest. It excludes unchanged live products and the economic
interpretation of arbitrary manual cash changes. It is not a forecast
of the full situation net worth. Each product projection assumes
execution of all its modeled payments; negative account balances are
a cash shortfall, not an actual overdraft or proof of feasibility.
The no-external-inflows path intentionally excludes all incoming cash,
including assumed loan disbursements/sale proceeds, while retaining
outflows as a conservative liquidity stress, not a second coherent
contract balance. No products or operations are written. No automatic
reconciliation of manually duplicated economic assumptions. The UI
allows one rate change and one extra payment per new loan, while API
supports multiple. Existing contracts and existing portfolio holdings
are not altered by this package; model modifications to them separately
using explicit identity and outstanding obligations. Saved scenario
versions remain subsequent work.

## Saved alternative scenarios (SIT-07C)

GET/POST /api/v1/cabinet/situations/{id}/scenarios
GET .../{id}/scenarios/{scenario_id}[?revision=N]
GET .../{id}/scenarios/{scenario_id}/revisions

Save payload: {id,scenario_revision,label,request:<scenario-preview
request including baseline_token>}. A new scenario uses revision 0;
an existing variant supplies its latest saved revision. The server
recalculates the submitted assumptions against a repeatable-read
baseline and rejects a missing/stale baseline token or a client-supplied
calculated result. The subsequent write locks the situation row,
checks the composition's current revision has not changed during
calculation, and checks the expected saved revision. It inserts only
a new scenario version; concurrent saves of the same version cannot
both succeed. Other source records may change after the consistent
read snapshot: the persisted result is an historical calculation
at that captured read, not a claim of freshness at commit time.

Each immutable row records situation revision, dates, versioned
calculation identifier, baseline token, canonical assumptions,
server-computed result and creation time. The wrapper saved=true means
the calculation was stored; the nested preview retains saved=false
and contract_effects=false (no execution or actual contract mutation).
Reading a saved version returns the stored data, not a new calculation
over today's balances. Metadata separately reports current situation
revision and latest scenario revision. A scenario can be based on
historical composition, with the original preview's current-source
limitations explicitly retained. Owner-only access; no grant to a
directory member or another profile. Export includes all versions.

Limits: 32 named variants per situation, 32 versions per variant,
128 total saved versions per situation, and 2 MiB per result.
These limits are checked under the situation lock. There is no
automatic pruning, delete or archive in this package. The editor
can save a computed baseline or variant as a new name or as a new
revision of an existing name; changes clear the save controls until
the user compares again. The saved library opens exact historical
results and assumptions. It does not automatically repopulate the
editable form from older assumptions or rebase a stale calculation.
Only explicit new previews can be saved. Existing real loan/asset
modifications remain separate subsequent work.

## Existing-product amendments (SIT-07D)

The preview and saved-scenario request now also accept amendments,
max 20, each referencing a distinct existing object_id. The
baseline token version changes to sit-07d-v1 and incorporates
the dated source values, object revisions and terms, ownership
eligibility, collateral flags, bound schedule and plan matching state.

Eligible source objects are active, nonarchived, solely owned by
the selected contractual person throughout the horizon, with an
explicit valuation on the fact date. Loan/mortgage objects require
the dated loan model and may not be a distributed-loan contract.
No unrecorded claim against an owner, other participant, or bank
is inferred. The catalog is only a candidate list; validation is
performed again by the server.

- {kind:"loan",object_id,rate_changes?,prepayments?}: append rate
  amendments and extra payments strictly after the fact date and
  within the horizon. Uses existing contract terms and their dated
  schedule, preserves previous recorded events, checks the observed
  principal against the modeled outstanding principal, and rejects
  fact dates between accrual cutoff and debit date. Accrued interest
  is still a modeled estimate, not independently verified bank data.
  Requires an eligible bound cash account. All linked historical
  plans must be fully matched at the fact date. Future linked plans
  through horizon must be entirely unpaid generated payments, exactly
  equal by day, currency and amount to the current modeled schedule.
  Future matched postings and recorded prepayments are rejected.
  Only those verified future plan IDs are removed from the variant;
  the new schedule is inserted once. Manual edit/omission of those
  IDs in the same variant is rejected. No disbursement is generated
  for an existing debt. Prior terms and cash facts are never rewritten.
- {kind:"property",object_id,horizon_value?} or
  {kind:"property",object_id,sale:{account_id,date,proceeds}}:
  either a nonnegative same-currency horizon value with no cash
  movement, or a full sale after fact date with explicit positive
  net proceeds into an eligible account and zero remaining asset.
  Sale is refused if the product is known to be collateral in the
  selected/current situations, has outstanding linked plans, or
  recorded future operations. Unknown encumbrances are not inferred.
  No tax, sale price, partial sale or payoff amount is invented.

The response has existing_sources, amendments, existing_effects and
existing_totals. Deltas are relative to the unchanged product's
conditional schedule or constant fact-date property value:
capital_delta = cash_delta + assets_delta - debt_delta. Debt delta
includes principal and accrued modeled interest. These are incremental
effects, not total future net worth. New-product effects remain
separate. Manual external flows can still duplicate economic
assumptions if the user enters them without identity links.
The preview does not rewrite existing contracts, valuations or
ledger entries. Saved versions retain exact results under the
calculation version they were created with; older versions are not
recalculated. The UI supports one rate amendment and one extra
payment per selected credit; API supports multiple.

Explicit exclusions: distributed-loan amendments, monthly-rate,
margin and credit-card models, shared ownership and sales of existing
portfolio holdings require additional product-specific modeling.
This package is not a bank reconciliation or execution service.

## Distributed-loan alternatives (SIT-07E)

The scenario preview and saved request accept distributed_amendments,
max 10 distinct loans. The baseline token now uses sit-07e-v1 and
includes the exact current distributed terms, revision, eligible source
and associated bank plans. A source must be in the composition
through the horizon, belong to the selected legal borrower, and have
a saved as_of exactly equal to the fact date. No recipient login is
needed. The comparison rejects known future actual postings and
unreconciled historical/partly matched linked bank plans.

Each amendment: {loan_id,account_id,baseline_plan_ids,baseline,alternative}.
The selected cash account must be in the eligible sole-owned monetary
scope and match the loan currency. Each graph contains up to 60
strictly increasing dates after fact date, through horizon:
{date,receipts:[],payment:null or DistributedPaymentRequest,
reimbursements:[]}. Receipts use the existing typed cash movement
format with unique ID, participant, date, amount and kind=receipt.
Payments use the existing preview allocator, with explicit participant
funding from that person's unapplied funds, owner's funds and optional
owner principal target. Reimbursements specify principal and previously
advanced bank interest; they use already received participant money.
The existing distributed calculation validates every step and the
closing snapshot, including private agreements from the original terms.
No future private rate agreements, private-interest settlement,
refund, refinancing or bank-rate edits are added by this package.

Baseline external receipts and bank payments must match the selected
unpaid plans exactly, by date, gross amount, sign, account and currency.
Do not net a receipt against a same-day payment. All known linked bank
plans due in the horizon must be included, and any past linked payment
must be fully matched at fact date. IDs may be used only once; manual
plan omissions/replacements in the same variant conflict. Selected
plans are removed only from the alternative, and replaced by
deterministic generated receipt/payment legs. An internal reimbursement
does not create another ledger receipt. An independent signed cash
identity checks that generated receipts minus bank payments equal
the change of the underlying net account outflow. Manual plan
association identifies the intended event; unrelated unlinked plans
cannot be identified automatically, and the user must avoid duplicates.

Results: individual bank principal/accrued interest, personal advances,
nominal participant receivables, participant-held cash liability,
account outflow and exact participant obligations for both graphs and
each date. The result includes cash, bank debt, receivable, held
liability and nominal capital deltas. Capital delta = cash delta +
receivables delta - bank debt delta - held liability delta. This is
not the fair value or recoverability of unsecured claims.

The ordinary top-level liquidity baseline is unchanged. For these
amendments, scenario.distributed_baseline and scenario.alternative
compare the two graphs with their own conservative reserve: opening
reserve plus each loan's peak increase in participant-held cash, including
the peak after receipts and before application. This is a fixed
upper-bound reserve applied across the whole horizon, not a time-varying
cash restriction or proof that all scheduled payments are feasible.
The no-external-inflows path is a cash stress test, not a second
coherent contract replay. Existing incomplete-data warnings remain.
Saved historical results include exact assumptions and participant
labels, without updating actual terms, plans, balances or journal.

The browser editor exposes both schedules, selected plans and participant
receipts, funding and reimbursements. Remaining work includes margin
and securities-specific risk models, cross-product collateral dynamics,
and integrated stress/acceptance of the full situation.
