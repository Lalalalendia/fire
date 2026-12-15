# CFIN-07A: exact multi-contract refinancing

A single prospective same-currency direct bank-to-bank settlement can
fully close one or several existing dated contracts and replace them
with one hypothetical dated loan. The user supplies an exact payoff
quote per old contract, the settlement date and the complete new
contract. The accepted dated loan engine calculates principal and
accrued interest on that date. Any mismatch rejects the scenario.
The new principal must equal the sum of those quotes. No additional
cash-out, partial settlement or cross-currency exchange is inferred.

Use a distinct settlement date outside any scheduled debit/accrual
interval and existing additional-payment date. Old future prepayments
and rates are removed only after the closure; earlier modeled events
must remain identical. Old explicitly listed fees after closure require
separate clarification and are rejected; the new contract's dated fees
are ordinary borrower outflows. The old payoff and successor opening
are marked internal with zero borrower cash. Principal and accrued
interest are separately reported; capitalized interest is a cost once,
not a new external draw. Cash payment calendar totals exclude both
internal legs. Full and remaining effective rates use the external
cash flow only, with the same conservative root policy.

Independent integer fixtures: two zero-rate contracts with different
debit dates settle 600 + 1800 into 2400, and a 100 fee is the only
refinance-day cash outflow. A 36500 loan at 10% accrues exactly 100
over ten days; together with a 1000 interest-free loan its successor
principal is 37600. With a 20 fee and zero successor interest, cash
payments are 37620 against original funding 37500. Reject wrong
quotes, wrong successor principal, duplicate targets and duplicate
successor identity. No underlying loan, ledger or plan is written.
