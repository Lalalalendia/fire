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
Tests use 36500 at 10% for 31 days (310) and +10pp from Jan 11
(inclusive: 9 days at 10 and 22 at 20, giving 530), exact 25% decline of 4000 against 3600 debt, zero asset value,
per-asset cent rounding and currency rejection. Also verify the
original 1m/21% + 7m/8%, 30-year example with distinct dates, initial
weighted rate 9.625% and full principal repayment.

API supports eight named cases, independently applied to the original
projection. Asset stress requires exact same-date owned active marks,
reconciled dated principal and complete additional-debt exposure,
all in one currency. Use full bank debt, not net debt after claims.
Mixed debt 3950 against asset value 4000 at -25% gives -950 equity.
Missing valuations and cross-currency marks reject rather than infer
a ratio. UI offers explicit contract selection, shock effective date
and asset decline; output and assumptions are saved like other reports.
Rate and asset stresses are separate sensitivities, not a simultaneous
market/liquidity prediction. Existing SITUATION cash stress scenarios
remain separate. Added integration and browser assertions.
