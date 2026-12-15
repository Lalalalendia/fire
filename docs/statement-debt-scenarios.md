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

The SITUATION adapter covers credit cards, installments and legacy
non-dated loans, excluding distributed bank aliases. Require a sole
owned, active, same-date valued object, explicit split matching that
valuation, eligible same-currency payment account and no later facts.
Every future linked plan must be fully unpaid and exactly match the
baseline gross outflows by date. Past linked plans must be fully
settled. Reject generic edits to those plans and plans already removed
by another adapter. Replace only changed cash schedules, with stable
generated identities. Original data, journals and contract plans remain
untouched. The UI preloads linked payment amounts but requires explicit
charge assumptions. Saved SITUATION scenarios retain the model input.

The PostgreSQL fixture uses two manual products and one legacy loan on
one account. It checks exact separate debt/cash/capital deltas, explicit
charges and conditional rate, unchanged plans, profile isolation, stale
tokens, partial matches and immutable scenario history. The browser
fixture configures both paths from linked payments at 375 and 1440 px.
