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
