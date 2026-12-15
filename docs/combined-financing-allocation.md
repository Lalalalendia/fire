# CFIN-06B: budgeted early-payment allocation

A deterministic heuristic allocates explicit dated same-currency
budgets to selected dated loans. Highest current nominal rate first
(ties: smallest payoff, then stable ID), or smallest exact payoff first
(ties: highest current rate, then stable ID). The exact dated engine
determines each candidate's payoff including accrued interest. A budget
never exceeds the sum available and a payment never exceeds the payoff.
Unused funds are reported, not silently invested or carried over.
Payments occur after regular settlement on the same common date;
unsettled debit/accrual intervals are not candidates.

Optional recycling covers up to the dated engine's 18,300-day horizon: on an original selected
regular payment date, reuse only the positive difference between
original and revised regular payments for that date/currency. Do not
reuse prepayments, fees, external draws or receipts; no carry across
currencies or dates. This is a hypothetical cash availability assumption
and not a liquidity guarantee or globally optimal debt strategy.
Explicit and recycled budget are shown separately. Limit 16 selected
contracts and 128 explicit budgets. Reject a selected contract
with an already planned future extra payment; instead edit manually.
The alternative preserves past model events and opening positions.
No cash, source or plan is written.

Integer fixtures: two zero-interest loans with different payment
days; 1200 budget closes first, 600 on Feb 5 and Mar 5 are recycled,
the remaining loan closes Mar 20, and total cash stays 3600. Another
fixture demonstrates two different priorities, exact 200 accrued
interest, capping at payoff and currency/identity validation.

The API and cabinet expose selected contracts, priority, prepayment mode,
multiple dated budgets, and optional recycling end. The alternative and
budget conservation table can be saved using the immutable calculation
mechanism. This strategy is compared separately from manual amendments
and refinancing until combined action ordering is explicitly supported.
PostgreSQL and desktop/mobile tests include exact budget, freed payment,
no write and incompatible amendment rejection.

## Long-horizon recycling

The same-date recycling horizon can span the full original repayment
term (up to 18,300 days from the fact date). Keep the 128 explicit
budget and 16-contract limits; the candidate dates are bounded by the
original contractual calendars. Cache each current payment schedule,
rebuild only when a funded allocation changes it, skip zero-budget
dates and contracts already settled, and bound repeated dated-engine
work by a calendar/event work budget. The underlying per-contract
prepayment limit remains unchanged; a request beyond that or the
work budget fails explicitly instead of returning a truncated plan.
Unused freed payments after payoff remain visible, never become
additional debt or cash investments. A zero-interest independent
30-year fixture verifies 180 exact recycled payments, 18,000 unused
after payoff, and all 54,000 of original principal paid once.
