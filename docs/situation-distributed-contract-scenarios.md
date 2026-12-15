# SIT-07H: distributed credit rate and refinance scenarios

Each variant continues the accepted dated distributed-credit replay. An
event is either ordinary receipts/payment/reimbursement, a change to the
same contract's rate, or a full exact-payoff refinancing. Each event date
must be strictly later than the previous event and inside the horizon.
Contract events occupy their own date; a rate change applies from its
effective day. Refinancing requires a quote for that day and a horizon
strictly after it. Use the existing tested rate and refinance core,
including preservation of participant allocations and personal claims.

The replacement is a conditional direct bank-to-bank settlement: the
entire old principal and unpaid bank interest becomes new principal.
Neither the new loan disbursement nor old payoff passes through the
borrower's selected cash account. Only the explicit borrower-paid fee is
a cash outflow. A later borrower-funded payment is still a personal
advance according to the existing allocation rules. No implied new
private-interest agreements or bank contracts are written.

The same gross cash-plan matching, immutable scenario versioning,
authorization, participant-held cash reserve and no-financial-writes
rules apply. A loan with a saved future rate that conflicts with the
proposed date is rejected by the existing rate preview. This deliberately
does not simulate mixed same-day bank payments and refinancing, different
currency, partial payoff or a new loan paid into the owner's account.

The independent integer-cent fixture first pays the old bank, then
compares a zero-rate amendment or exact refinancing with a 1,000 RUB fee
and a later 1,000 RUB borrower payment. Assert separate fee and payment
cash legs, zero invented disbursement, unchanged private claims at the
transition, closing debt/receivables, and a 1,000 RUB decrease in capital
from the fee alone. Invalid quotes and dates fail; saved results retain
the exact version. The cabinet test exercises the refinance editor
at 375 and 1440 px without changing the saved credit revision.

## Conditional recovery of participant claims (SIT-08B)

The same explicit participant-level recovery percentages may be applied
to both closing paths. A missing assumption means nominal recovery;
0% means conditional total impairment. Calculate recoverable amount
per participant in exact decimal basis points, rounded to the nearest
minor unit (ties away from zero). Only genuine third-party claims count;
the borrower's own economic share is not a receivable. Unknown and
duplicate participants and values over 100% are rejected.

Return nominal receivables, recoverable amount, impairment, a separate
alternative capital adjustment relative to nominal, and the incremental
capital comparison under the same assumptions. No bank liability, cash
plan, held-cash reserve, or legal obligation changes. This is a
conditional valuation stress, not a probability of default or a
forecast of when a recovery arrives. The separate liquidity sensitivity
package models cash timing. The test verifies complete nonrecovery
against independent integer-cent debt and advance totals and a 50%
participant recovery with cent rounding.
