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
