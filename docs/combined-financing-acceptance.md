# CFIN-10: extended integrated acceptance

This integration branch combines the already reviewed long-horizon
allocation, existing fee reconciliation, explicit statement rules,
and ordered strategy changes on the accepted CFIN and SITUATION base.
Do not merge overlapping component PRs independently after accepting
this tree. Required checks are rules, verify, container, cabinet and
ci-required. Acceptance includes real PostgreSQL and Chromium tests
at 375 and 1440 px, saved immutable calculation and scenario history,
independent cents/date oracles and visual inspection of the resulting
screenshots. In particular inspect funding-composed, funding-calendar,
funding-allocation, statement-debt-grace and liquidity output.

Supported scope: original and statement-balance dated loans, canonical
distributed exposure and its existing SITUATION forecast, brokerage
margin through the existing market adapter, conditional statement
repayment rules, same-currency internal refinance with explicit
successor accounts, exact separately linked fees and per-account
cash stress. All changes are scenarios, never actual writes.
The resource limit for dated prepayments and computation remains
explicit; the long-horizon funding calendar is not a long-horizon
bank-account liquidity guarantee (cash model up to 366 days).
Grace/minimum rules require known explicit terms; no new revolving
draws, bank-specific grace tranches, penalties, FX or inferred
collateral enforcement. No release until combined CI, actual visual
review, patch version increment and confirmed deployment target.
