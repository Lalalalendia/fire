# Distributed loans

DIST-01 is a calculation model, not a persisted cabinet or payment service.

One bank principal is allocated in exact currency units to 1–100 participants.
The opening shares must sum to the bank principal. The opening date excludes
accrual; each bank payment date includes accrual on the preceding balance.
Same-day payments replay in supplied order. Rate history and actual day basis
reuse the existing payoff engine. Interest is rounded at each bank payment
and the final estimate, first on the aggregate; participant minor units use
largest remainder with stable participant ID tie-breaking.

Bank payment components are explicit inputs. Interest must be cleared globally
before principal is reduced. Allocations must sum to both confirmed components
and may not exceed individual balances. A participant may fund another's
interest; the funding transfer is not the allocation and is outside this stage.
No bank fees, penalties, opening accrued interest, or alternative bank rounding
are supported in this initial model. Incompatible statements are rejected,
not silently reconciled. The result is a calculation, not a verified bank balance.

## Independent example

2,000,000 RUB at 21%, ACT/365, two equal participants, ten days:
aggregate interest = 2,000,000 * 0.21 * 10 / 365 = 11,506.85 RUB.
A receives 5,753.43 and B 5,753.42. Bank applies 200,000 principal to A.
Over the next ten days the aggregate interest is 10,356.16 RUB:
A 4,602.74, B 5,753.42. Principal remains 800,000 and 1,000,000.

## Owner funding (DIST-01B)

The legal bank borrower can have no initial economic share, or have one of
the existing shares. Each confirmed bank allocation may be partly funded by
the owner. Such funding for another participant creates an interest-free
reimbursement claim, with principal and paid bank interest tracked separately.
The unfunded remainder is attributed to the respective participant; other
third-party funding is not supported by this wrapper yet. Paying the owner's
own allocation does not create a claim.

A direct reimbursement reduces the claim, not the bank loan. Bank payments
on a date are processed before reimbursements on that date. Reimbursements
before the advance or above its component balance are rejected. The result
reports gross bank cash paid by the owner, advances, recovered funds, net
cash outflow, outstanding claims and each participant's total obligation.
It measures principal exposure, not probability of default.

Example: owner pays 300,000 RUB principal at inception, 150,000 per
participant. Bank principal is 1,700,000; claims are 150,000 each. The
participants still owe 1,000,000 principal each. At 21% ACT/365, 10 days
afterward the aggregate bank interest is 9,780.82. A reimbursement of
50,000 to the owner reduces their claim to 100,000, not bank principal.

Private interest, gifts/forgiveness, funding before the actual bank
application, other payers, and scenario projections require explicit
future terms/events. The initial interest-free policy must not be used
to infer or rewrite an existing agreement.

## Cash received versus bank application (DIST-01C)

All participant money in this layer is transferred through the owner. Receipts
and refunds carry unique source IDs and dates. The bank allocation, its owner
funded portion and the claim reimbursement remain separate events. The same
receipt cannot fund both the bank and a reimbursement. Funds are tracked per
participant; a payment for A cannot silently use funds held for B.

For each date replay receipts first, confirmed bank payments in input order,
direct claim reimbursements, then refunds. This is a declared date-only
convention, not intraday bank reconciliation. The model rejects negative
participant cash and duplicated receipt/refund IDs. The input must describe
all movements from the opening date; no opening cash balance is assumed.
A receipt by itself neither reduces bank principal nor settles a claim.

The per-person identity is received = bank applications funded by participant
+ reimbursements to owner + refunds + unapplied cash. The owner cash exposure
from personal funding excludes unapplied cash; net account outflow subtracts
cash held for participants from that exposure. Both figures are reported.
The latter is an account-flow calculation, not available personal liquidity.

Example: owner closes a 2,000,000 RUB bank loan with personal funds. A later
transfers 400,000, 300,000 is applied to reimbursement, and 50,000 is refunded.
Bank balance remains zero. Claims on A and B total 1,700,000; held cash is
50,000 and the owner's net account outflow is 1,650,000.

This layer requires explicit attribution for actual bank payments. Direct
participant-to-bank transfers, other funding sources, opening cash balances,
intraday ordering and immutable database references require later work.

## Persistent cabinet storage (DIST-02)

A distributed loan references one existing active loan or mortgage object.
The opening legal borrower must match its historical contract person on the
opening date. The borrower and all economic participants must be active
people from the authenticated profile. The borrower need not have an
economic share. There is at most one distributed loan per bank object.

All operations are validated by the DIST-01 calculation before saving. The
database stores an append-only history of complete calculation snapshots:
the input, result, label, and explicit calculation version. Each write
checks the expected revision under a row lock; a failed write preserves
the previous version. Opening borrower, principal, shares, rate, date
and day-count convention are immutable. Subsequent history corrections
are separate new snapshots, not modifications of the old revisions.

Authenticated API under /api/v1/cabinet/distributed-loans:

- GET / — list with optional after UUID cursor.
- POST / — create from id, bank_object_id, label and terms.
- GET /{id} — current revision, input and result.
- POST /{id} — save expected revision, label and terms.
- GET /{id}/revisions — history metadata with optional after revision cursor.
- GET /{id}/revisions/{revision} — historical snapshot.

Each participant and object reference is profile-scoped. Mutating requests
use the cabinet's origin checks. Export includes loan links, participants
and every revision. Historical revisions stay readable when the linked
bank object is later archived.

The loan link is a reference, not bank-statement reconciliation. Saving
these calculations does not create ledger entries or plans, alter bank
object settings, or add claims to the capital summary. Bank amounts still
require verification against statements. The borrower is validated at
creation; later changes to the bank object's contractual ownership are
not synchronized automatically. Participant logins, UI, stable event-level
bank references, and migration from snapshot history to normalized payment
records are subsequent work.

## Bank statement reconciliation (DIST-03)

Bank observations are independent evidence. A check compares principal and
optionally unpaid accrued interest against the saved calculation revision on
the same as-of date, using exact minor-unit amounts. A missing interest
amount is unknown, not zero. A signed delta means bank minus calculation.
Offsets between principal and interest do not cancel a mismatch. Results
are match, principal_only, or mismatch; these describe the supplied balance
components, not verification of the statement's authenticity.

The observation may contain the next scheduled payment date and amount
from the statement. This is informational; the full payment schedule is
not compared yet. Fees, penalties and a bank's alternative rounding or
accrual rules require explicit reconciliation before being incorporated.

GET/POST /api/v1/cabinet/distributed-loans/{id}/revisions/{revision}/bank-checks
lists (with optional after UUID cursor) or appends evidence to a specific
immutable revision. A POST accepts id, source_ref and observed. Repeated
IDs on the same revision are rejected. Only the authenticated profile
can read or append its evidence; writes use the cabinet origin check.
Export includes all checks, including discrepancies. Checks do not
alter calculations, allocations, bank objects or ledger entries.
A newer calculation revision needs its own check; old evidence remains.

## Payment allocation preview (DIST-04)

POST /api/v1/cabinet/distributed-loans/{id}/payment-preview accepts the
current revision and a payment object with date, participant_funding
([{participant_id, amount}]), owner_funding and optional owner_principal_target.
It uses only participant receipts already available in the saved revision.
The payment date must not precede the saved evaluation date.

The proposed total is the sum of those sources. The supported bank contract
uses interest-first settlement. Participant cash pays that participant's
accrued interest first. The borrower funds any remaining necessary interest,
allocated by exact outstanding minor-unit weights, then the remaining
participant cash pays their own principal. Borrower-funded principal is
allocated in proportion to remaining principal or entirely to a selected
participant. Stable participant IDs break equal minor-unit remainders.
A borrower can pay their own economic share without a self-claim.
Borrower funding for another person creates an explicit reimbursement claim.

If the bank needs interest that the specified funding cannot cover without
using another participant's cash, the proposal is rejected. Excess above
available participant cash, above an individual obligation or above the bank
balance is rejected rather than silently moved to another participant.
The full resulting cash ledger is replayed to check conservation.

The response contains the original revision, proposed bank payment,
owner advances, updated terms and calculated result. The preview does not
write anything to the database. Only after the bank confirms the payment
and its split should the caller explicitly save the proposed terms using
the same expected revision. A subsequent change makes that save stale.
No bank API call or payment initiation takes place.

Example: 2,000,000 RUB at 21% ACT/365, ten days elapsed, A has transferred
200,000 RUB and B has not contributed. The accrued interest is 11,506.85:
A owes 5,753.43 and B owes 5,753.42. If the borrower contributes 5,753.42
toward B's interest, A's remaining 194,246.57 pays A's principal. The
borrower holds a 5,753.42 claim on B; B's principal is unchanged.
The proposed bank principal is 1,805,753.43 RUB.

A regular payment and an extra payment use the same allocation model.
Payment deadlines, planned installments, late-payment costs and personal
schedule recalculation remain separate future features. Alternative bank
payment priority or cross-participant funding requires explicit policies.

## Personal advances and interest (DIST-05)

A distributed loan may include optional `private_terms`, containing
`agreements` and `interest_payments`. Each agreement refers to an actual
borrower-funded advance by bank payment index and participant ID. Set the
agreed annual rate explicitly (zero is supported) and an optional final
repayment date. Missing agreements preserve the previous interest-free
calculation; missing due dates are reported as undated rather than current.

Interest accrues only on the remaining principal personally advanced by the
borrower. Use the existing contract day-count convention. The opening date
is excluded; a repayment reduces the basis after accrual through that date.
The exact weighted accrual is carried across principal changes and rounded
to currency precision cumulatively per advance. No compounding, penalties,
interest on advanced bank interest, or automatic copying of the bank rate.

Direct principal and bank-interest reimbursements retain their existing
meaning and apply separately to the oldest advance of the participant
(first bank payment index). A private interest payment is a separate dated
event referencing an advance, with a unique ID and an explicit amount.
It is validated against accrued unpaid private interest and against the
participant's available cash. It cannot consume another person's cash or
reduce bank debt or the reimbursable advance twice. Same-day event ordering:
receipt, bank payment, reimbursement, private interest payment, refund.

The entire remaining advance and its unpaid private interest are overdue
only on dates strictly after its agreed final repayment date. The result
reports each advance, per-participant obligations, overdue and undated
amounts, private interest paid, and the owner's net cash outflow after
private interest. Accrued but not yet overdue private interest is included
in the remaining claims; the field name private_interest_due denotes
unpaid accrual rather than necessarily a past-due amount.

For example, the borrower advances 150,000 RUB at 21% on January 1.
The participant reimburses 50,000 of principal on January 6.
On January 11, ACT/365 interest is
(150,000 * 5 + 100,000 * 5) * 0.21 / 365 = 719.18 RUB.
An interest payment of 300 leaves 419.18 unpaid. If the agreed final
repayment date is January 8, 100,419.18 RUB is overdue by three days.
A second participant's undated advance does not become overdue by inference.

The cabinet stores private terms and results in immutable calculation
revisions, tagged dist-05. Previous snapshots without the optional field
retain the dist-01c model and remain readable. Payment preview preserves the
private agreements. Removing the whole private section implicitly is rejected;
explicit corrections are saved as new revisions. References currently use
the payment index within that full revision; stable event IDs and targeted
repayment selection remain follow-up work. Bank installment arrears require
an explicit payment calendar and are not inferred from private due dates.
Neither bank nor private payments are initiated by the service.

## Scenario comparison and participant schedules (DIST-06)

POST /api/v1/cabinet/distributed-loans/{id}/forecast accepts the current
revision and forecast: {horizon, baseline, alternative}. Both plans use the
same saved calculation, bank contract, and end date. Each plan contains up
to 60 steps; each step contains a payment-preview request and optional
hypothetical receipt events dated on that payment day. Steps must be
strictly increasing, after the saved evaluation date, and within the
horizon. Receipts are not real transactions.

The forecast uses the DIST-04 allocation policy for each payment. It
rejects insufficient participant cash, duplicate receipt IDs, excessive
payments, cross-participant cash usage, and invalid dates. Remaining
balances are accrued through the horizon even when no payment is planned.
The response includes the initial state, each dated payment, the closing
state, per-person principal and interest balances, personal claims,
cumulative bank payment components, and participant-funded bank payments.
It also reports interest saved and principal reduction (baseline minus
alternative), and additional personal claims and owner cash outflow
(alternative minus baseline). Differences are signed. Bank interest in
period includes both paid and unpaid interest generated after the start.

For example, on a 2,000,000 RUB loan at 21% ACT/365, two participants
each pay 30,000 on day 10. Compare that same payment with another
300,000 funded by the owner on day 10. Through day 20, bank interest
is 22,734.70 versus 21,008.67; bank principal is 1,951,506.85 versus
1,651,506.85. Bank interest saved is 1,726.03, but additional owner
cash outflow and personal claims are both 300,000.

This is a deterministic projection of explicitly specified future cash
flows, not a probability-of-default model, bank-generated amortization
schedule, or automatic choice of an optimal prepayment. Existing private
agreements accrue under their saved terms. Hypothetical new owner advances
have no new private interest agreement and no repayment deadline. Future
direct reimbursements and new private agreements are not yet modeled.
No forecast changes a database revision, posts a ledger operation, or
initiates a payment. Actual payments must still be confirmed and saved
through the existing APIs. Historical balances and cumulative payment
totals include the source snapshot; bank_interest_in_period excludes
interest accrued before that snapshot.

## Next stages

- DIST-02: persistent bank loan and participant links, revisions and access.
- DIST-03: broader accrual policies and statement reconciliation.
- DIST-04: participant transfers, bank applications and explicit funding attribution.
- DIST-05: advances, reimbursement claims, arrears and reversals.
- DIST-06: participant schedules and scenario forecasts.
- DIST-07: statement import and discrepancy review.
- DIST-08/09: owner and participant UI, authorization and privacy.
- DIST-10: reminders.
- DIST-11: refinancing and changed terms.
- DIST-12: independent oracle, property and end-to-end testing.

Do not deploy the calculation as a complete debt ledger until funding attribution,
reconciliation, and access controls are implemented.
