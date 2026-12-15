# CFIN-08A: explicit conditional risk tests

The rate sensitivity changes only selected dated contracts. Add an
explicit positive number of basis points from a future date, including
any later originally scheduled rates, within the accepted rate range.
Reject unknown contracts, duplicate targets, out-of-term dates and any
change to modeled events before the shock. Opening principal, accrued
interest and active rate must remain unchanged. The dated engine
recalculates each schedule; report currency-specific future payments,
interest, differences, peak future calendar-month cash outflow and
last payment. No inferred variable-rate loan or policy-rate forecast.

Static asset sensitivity discounts each same-date selected asset by
the specified basis points with existing nearest-cent rounding. Keep
bank debt fixed, show equity before/after and debt-to-value; zero
asset value has no ratio. This is not net worth, legal collateral
coverage, broker margin call or forced liquidation. No FX.
Tests use 36500 at 10% for 31 days (310) and +10pp after ten days
(520), exact 25% decline of 4000 against 3600 debt, zero asset value,
per-asset cent rounding and currency rejection. Also verify the
original 1m/21% + 7m/8%, 30-year example with distinct dates, initial
weighted rate 9.625% and full principal repayment.
