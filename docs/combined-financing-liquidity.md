# CFIN-06C: verified scenario cash-plan replacement

The existing SITUATION scenario endpoint accepts an optional funding
request (group ID, exact CFIN preview token, typed CFIN request, and
explicit successor cash account for refinancing). It also requires
the existing cash-baseline token. Both the funding sources and the
SITUATION baseline are read in the same repeatable-read transaction.
The CFIN preview must match its group composition revision and the
cash fact date. Do not mix with manual plans, other hypothetical
products or other contract amendments. Existing stress cases remain
available over the alternative plan set.

For every original contract require a same-date principal valuation
equal to the modeled principal, sole ownership, active membership
through horizon, and an eligible linked cash account. Reuse the
existing generated-plan verification (all past linked plans settled,
future generated plans fully unexecuted and exact by date/account).
Reject later recorded events, future postings, split accrual/debit
cutoff and duplicate plan identity. Replace only changed cash schedules,
leave unrelated cash plans and unchanged contracts untouched.
Existing future fee assumptions and new external draws are excluded
until explicitly reconciled with owner cash plans; a hypothetical
refinance successor's owner-paid fee is a new outflow. Refinance's
internal payoff and opening produce no cash flows. Require explicit
same-currency cash account for the hypothetical new loan.

The result reports verified, replaced and generated plan IDs and signed
per-contract cash differences, and the existing per-account/currency
liquidity and stress projection (including reserves). This is an
analytical scenario only: no real plans, debt, ledger or transactions
are changed. Existing cash horizons are at most 366 days. Saved
SITUATION scenario versions recompute and check both tokens.

The cabinet asks for a cash horizon and, for refinancing, an explicit
successor account. It presents original and alternative closing balances,
minimum balance, first deficit and no-inflow closing per account.
A two-account fixture starts with 2000 and 1000, two staggered contracts
and four old installments within the 50-day window. Baseline balances
are -400 and 1000; after the full refinance, the first account is 800
and the second -300 (100 fee plus 1200 new installment), so a positive
aggregate cannot hide the second account's deficit. Manual prepayment
replacement, both stale tokens, missing/wrong account, conflicting
edits, owner isolation, exact unchanged export and real mobile/desktop
browser path are also exercised.

## Existing owner-paid fees

Original contract fees inside the cash horizon must be separately linked
non-generated outflow plans on the contract's bound cash account. Reconcile
them by date, currency and exact gross amount independently from generated
repayments; all must be fully unpaid. Fees already represented by a plan
stay unchanged when replacing amortization. Report verified fee plan IDs.
Reject missing, extra, matched or consumed plans and changes to existing
fee assumptions in an alternative; no silent double-count. A new
hypothetical successor fee remains an explicitly generated outflow.
The same-day fee fixture distinguishes a 50 fee from a 500 installment,
keeps the original fee identity when replacing the debt payment, and
rejects missing and surplus manual plans.

For a loan or mortgage with an automatic schedule, the object movement form
allows an explicit one-off owner-paid fee (`separate_fee: true`) on the bound
cash account. It is an expense and a non-generated plan. Regular manual
installments remain forbidden while the schedule is bound. Fees are not
regenerated, and must be reconciled or removed before rebinding the schedule.
