# SIT-07F/G: market scenarios integrated into a situation

The market amendment is one combined portfolio + associated margin source.
It references an authorized existing portfolio object and requires its
single dedicated brokerage cash account, sole legal/economic ownership,
unchanged membership and ownership across the horizon, confirmed same-date
marks, and every opening trade reconciled to that cash account. If a
margin product exists it must be in the situation and have a confirmed
same-date valuation, currency and stored tariff. Other linked margin
accounts, unrelated collateral, conflicting product plans and future
actual postings are excluded. Multi-broker, multi-currency and shared
portfolios are deliberately not eligible in this first package.

The confirmed margin balance includes principal and unpaid charges;
the user explicitly supplies the unpaid part. Both paths use the
same opening split. The base tariff is loaded from the stored product;
alternative future tariffs can replace individual dates. Margin draw,
principal repayment, cash-paid fees and capitalized fees are distinct.
For optional coverage the user specifies both collateral haircut and
stress drop and explicitly assumes that all closing portfolio assets
are collateral. This is not a broker liquidation threshold.

Baseline gross dated cash legs of portfolio trades and margin movements
must equal all fully unpaid future plans on the dedicated broker account,
by date and incoming/outgoing direction. No manual replacement of those
plans is allowed. Only those original plan identifiers are replaced in
the alternative, using deterministic identifiers; the rest of the
liquidity model is unchanged. Generated funding and trade cash are added
once; capitalization never creates cash. The independent cents fixture
compares 100 shares at 120 against 80 at 110, sale/purchase commissions,
500 repayment and 10 paid fees. Baseline cash closes at 9,990 and
alternative at 12,375; debt decreases by 500, market value decreases by
3,200, and incremental capital changes by -315 RUB. Historical saved
versions retain their calculation version and results.

The cabinet exposes basic dated trades, price marks, margin movements and
one prospective unified annual tariff change. The API supports the full
tariff schedule. This package does not execute broker trades, automate
margin calls, infer FX or taxes, or model multi-currency/shared collateral.
