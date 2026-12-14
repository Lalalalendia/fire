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

Next: SIT-05 authoritative consolidated balance with explicit valuation
dates, legal vs economic ownership, deduplicated underlying obligations
and missing-source/overlap diagnostics.
