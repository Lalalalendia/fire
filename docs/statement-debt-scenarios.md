# Statement debt scenarios: cards and installments

The confirmed opening debt is split explicitly into principal and unpaid
charges. Each dated path specifies interest, fees and cash payments.
Accrued charges are paid before principal, with no capitalization or
new borrowing. The model never derives a grace period or minimum
payment formula from a card label or a nominal APR. It supports a
separate conditional simple-interest assumption on outstanding
principal only, with an explicit inclusive effective date and day-count
convention. Explicit and calculated interest cannot be mixed in one
path. Interest is rounded at each stated payment/charge cutoff and at
the horizon; this is not a claim about a bank's monthly rounding rule.
An explicit zero charge is a scenario assumption, not bank verification.

The opening debt, new interest and fees, and cash payments reconcile
exactly to the closing debt. Compare cash, debt and incremental capital
without treating a reduction in principal as an expense. Reject currency
mismatch, past/duplicate/out-of-horizon dates, negative values,
overpayments and conflicting interest modes. Up to 366 days and 366
steps per path. The first independent fixture has 1050 initial debt,
70 new charges and 600 repayments, versus 10 new charges and 800
repayments; closing balances are 520 and 260. The second fixture
verifies 36500 principal at 10% Actual/365, inclusive rate start,
charge-first settlement and no interest on unpaid charges.
