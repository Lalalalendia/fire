# CFIN: analytical combined financing

A combined financing projection references independent contracts and never
creates a loan, cash account, legal balance, or ledger movement. Each
contract uses the existing dated-loan engine with its own first payment,
calendar, debit/accrual cutoff, rate history, term and prepayments.
Money is exact Decimal in the original currency; no implicit FX.

The first core package supports up to 32 dated loans/mortgages. Regular
payments and additional payments retain the underlying engine's date and
principal/interest allocation. Fees are explicit dated borrower outflows.
The opening basis is origination or a statement balance; a statement
opening is a liability, not a cash receipt. The schedule and historical
points are contractual projections, not verified historical payments.
Current principal and accrued interest are snapshots of that model.
All totals, daily events and monthly buckets are separated by currency.
The weighted rate is principal-weighted on the date, excluding fully
paid contracts; rate changes take effect on their own dates.

The effective rate is annual ACT/365 XIRR on the known borrower cash
flows (same-day netting, positive draws, negative payments/fees).
It is not a statutory APR. With one positive-to-negative change the
discounted positive/negative ratio is strictly increasing in log(1+r);
bisection with log-sum-exp solves it. For other sign patterns report
non-conventional flows, without falsely claiming multiple roots or
choosing one. Unsupported rate bounds and missing signs are explicit.
The full-horizon rate is unavailable if an opening statement replaces
missing origination history. The remaining rate uses modeled debt
(principal + accrued interest) as a hypothetical opening benefit on
as_of, with future dated flows; it is not a new receipt. Unknown fees
are flagged and all cost results are conditional on known fees.

The independent fixture uses two zero-interest loans with staggered
dates and 2/4 payments, plus USD separation. A 365-day 1000 loan at 10%
and 100 upfront fee gives 1100/900 - 1 effective annual rate. Another
fixture compares every individual row of the 5/30-year contracts to
the accepted dated engine, including a rate change and a prepayment.
Duplicate identity, fee currency mismatch and late non-conventional
draws are tested. No database or browser behavior is claimed by this
core-only PR.

Next: versioned groups in SITUATION; server-side authorized sources,
same-date confirmed balance and ledger reconciliation status; long
calendar and graphs; isolated alternatives and refinancing lineage,
associated assets, then combined PostgreSQL and real browser acceptance.
