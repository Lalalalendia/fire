# SIT-10: combined situation acceptance

Integrates the five pending scenario/graph packages in a single branch
based on the accepted distributed-credit scenario implementation. All
original targeted PostgreSQL, core and browser tests remain mandatory;
the integration adds a mixed-product test instead of replacing them.
The calculation version is sit-10-v1; prior immutable snapshots retain
their own version and stored results. The scenario editor modules are
separated to preserve the existing 600-line hard source-file limit,
with the new module included in both immutable and legacy static routes
and in the independent static digest test.

## Combined fixture

One owned situation contains a reconciled securities portfolio, its
margin product and dedicated brokerage cash account, an owned property
pledged to a distributed mortgage, an ordinary loan, two participants
without separate login accounts, RUB and USD cash accounts, and an
alternative asset purchase. The same request includes portfolio sales
and purchases, a margin repayment, a property revaluation, a regular
loan prepayment, distributed owner funding and direct refinancing,
conditional participant recovery, and a paired internal transfer.

Independent integer-cent expectations:

- RUB baseline cash 57,990; alternative 57,775. USD cash stays 777.
- Alternative main account closes 44,400 and broker 13,375.
- Market capital effect -315, property -1,000, regular loan 0,
  distributed refinancing fee -100, hypothetical asset +500.
- 8,500 nominal participant receivables; conditional 50% recovery
  gives a 4,250 impairment but does not reduce legal bank debt or cash.
- Stress applied to generated alternative receipt and payment plans:
  750 not received, 750 deferred, 200 extra expense. RUB cash falls
  another 1,700 to 56,075; USD and the original projection are unchanged.

The test compares the factual export and balance before/after previews,
rejects access by a different account and stress on a replaced plan,
invalidates the token after a changed valuation, and checks immutable
saved history. Real Chromium at 375/1440 px opens the graph, reads the
saved full result, then constructs and saves a stress case in the
calculated scenario editor. The existing required CI and release
visual review remain gates; this is not evidence of deployment.

Scope remains explicit: one brokerage cash binding per eligible
portfolio, sole ownership, same-currency direct bank refinancing.
Several independent products/portfolios and currencies may coexist;
no implied rights to shared assets, implicit FX, partial payoff or
automatic margin calls. The calculation does not execute transactions.

## Visual review

The initial browser artifact exposed a real small-screen usability defect:
the inherited aggressive word wrapping broke financial amounts and headings,
and the fixed-width graph required horizontal scrolling. The correction
keeps date and formatted money cells intact, gives table columns readable
minimum widths with local scrolling, and uses a vertical directed graph
with four neighbors per page on compact screens (12 on wide screens).
The integration test now checks the graph's horizontal fit, money/date
cell geometry, local scrolling, and captures the opened market and stress
details rather than only the start of the report. Visual review of the
new artifact and all required CI checks remain release gates.
