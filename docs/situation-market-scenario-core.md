# SIT-07F/G: pure margin and portfolio scenario calculations

The scenario kernels are read-only and use the accepted margin tariff and
portfolio accounting engines. They do not update a financial object or
post a ledger operation. The API and cabinet integration are a subsequent
package. The opening date is an end-of-day fact; the forecast is strictly
after that date, for up to 366 calendar days.

## Margin

Both variants use the same explicit opening principal and unpaid fee
liability. On each future date the order is principal draw and repayment,
existing tariff engine's rounded daily charge, then fee payment and/or
capitalization. A tariff is active from its effective date. Exactly one
opening tariff and up to 63 subsequent versions are allowed. The user must
specify when accrued fees are paid or capitalized. Negative principal or
unpaid fees, duplicate movement dates and cross-currency movements fail.

Broker cash delta = draws - principal repayments - cash-paid fees.
Capitalization is not cash; accrued but unpaid fees remain a liability.
Closing debt = principal + unpaid fees. Funding capital delta between the
variants = cash delta - debt delta. This is not the whole situation's
future net worth. Closing collateral and stress assumptions are explicit;
the coverage figures use the existing discounted marks less total debt,
not a broker-confirmed margin-call or forced liquidation threshold.

The integer-cent test uses principal 100,000 RUB, opening unpaid fees 50,
daily annual basis 365, 36.5% and then 73%. Independent cents expectations
are computed using division by 1000 and 500; no tariff-engine call is used
for the expected results.

## Portfolio

Opening quantities and marks are read from a fixed portfolio snapshot.
All open positions need marks on the opening date; stored future facts
are rejected rather than silently mixed into a scenario. Each variant
appends explicit future trades and dated price assumptions. Unchanged
positions may carry their opening marks; mark dates remain visible.
An unvalued closing position or an oversell is rejected by the existing
accounting engine. Cash includes commissions exactly once. Preserve
broker-account, date and currency for every prospective trade.

For each currency separately, capital delta = closing market value
difference + future cash difference. Realized gains are not added again.
No FX, tax estimate, margin draws, or automatic cash transfers are assumed.
The exact-cents test buys/sells 100/30/10 shares with fees and distinct
marks, and calculates expected position, proceeds and capital directly.

## Integration gates

- Bind margin to its existing brokerage account and confirmed same-date
  principal; the opening unpaid fee amount must be explicit, not inferred.
- Admit only products and cash accounts in the authorized situation;
  require a current baseline token including revisions and assumptions.
- Require explicit exact unmatched cash-plan coverage before replacing
  plans; never treat margin draw as free external cash.
- Avoid duplicate cash between margin funding and portfolio trades;
  compare per currency and cash account.
- Preserve scenario version history; include portfolio and margin
  assumptions in saved versions and preview results.
- Add PostgreSQL, stale-token, ownership, cash conservation and real
  browser tests before declaring SIT-07F/G accepted.
