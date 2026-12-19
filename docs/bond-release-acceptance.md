# BOND-06 — release acceptance

## Historical workbook evidence (not live market data)

The three original workbooks were inspected read-only, including stored formulas and cached values. No external link or VBA was executed. Only the minimal historical numerical test fixtures are committed, not the workbooks themselves.

| Source | Evidence | Acceptance decision |
| --- | --- | --- |
| калькулятор облигации(1).xlsx | Лист1 C2,C4,C7:C15,C21,B24:B39. 35 units, 94.8%, nominal 1000, NKD 6.69, fee 0.04%, 16 coupons 9.22 gross. Cached purchase 33427.51566; round total fee to 13.37 and purchase to 33427.52. Cached C18 is simple annualized profit, not XIRR. | Gross coupons 5163.20, full nominal 35000, profit 6735.68; independent dated IRR root. Excel tax 13% on coupons produces fractional-cent receipts 280.749. For illustration aggregate receipt rounds to 280.75; do not pretend to calculate actual tax on an individual security. |
| Облигации.xlsm | Sheet 1 row 318, historical 18.08.2021, bid 100.025%, NKD 11.27, nominal 1000, broker 0.06% and exchange 0.0125% from ИФ F2/K2. M318 cached 1012.36. | Correct dirty price 1011.52 plus rounded total fee 0.73 = 1012.25. Legacy formula adds NKD again inside percentage conversion. No screener or VBA port. |
| супертабличка.xlsx | Five sheets 1–5, C1,C3,C5:C11,C14:C16,C23,B27:B79; six-sheet total includes invalid sixth issue. Face C1:C4 loan 210000 at 3%, 204 months, education grace calculation; sixth sheet has 384 errors, движок 1374. | Five known issues: 192 securities, cost 152904.83, nominal 192000, annual gross coupons 14240.88, complete gross coupons 95505.92 in the **historical assumed 182-day schedules**. Sixth unknown position marks projection incomplete, not zero. Education credit's grace-period formula is not a standard annuity; do not assert legacy Face balance equivalence. |

SHA-256 of inspected files: calculator 31838b3d7550ee4dc03bc35a5b9521df7dea7db60bbe4655b09145facbea136a; screener 05b0cb42c17dac7f24b071a3171f49e76e6147f0101af9d383a5d44fb4c2ee2c; super eb9e1d1c0f03822e697ae0c9eb5654faba47a6636d93bd7b9b6ecce3fd190042.

## Acceptance checks

- tests/bond_excel_reference.mjs: seven historical purchases, independent cent arithmetic and dated IRR, per-date portfolio sums and unknown sixth.
- tests/bond_inverse_oracle.mjs: 48 exhaustive integer-cent coverage scenarios and 48 funding scenarios; independently proves minimality at one kopeck less. No production calculation used to generate expected values.
- tests/bond_resource_acceptance.mjs: 4 issues over 30 years, 4 versus 400000 securities, bounded event count, direct and reverse mixed burst, readiness, bounded response size, timing metrics. Docker logs resident/peak memory and CPU snapshot. No claim of production throughput from CI.
- tests/bond_restore.mjs: verify before and after the existing real pg_dump/pg_restore, immutable terms/archival, position basis, cash binding, loan and reverse result, export invariance and cross-profile denial.
- Existing browser and release tests, PostgreSQL migration/restore tests, architecture, rustfmt, clippy, unit and container checks remain required.

A shared 2-per-process admission limit now covers **both direct and reverse bond/mortgage computations**, public and private. Extra requests return 429 rather than queue unlimited blocking tasks. A slot remains owned until its worker finishes. Other calculator routes are unchanged. The source transaction is released before scenario execution. Limits and benchmarks are not a production SLA.

Release gate: BOND-05 and BOND-06 rules and ci-required; review browser artifacts at 375/1440, integrate stacked branches in order, rerun checks on main, then separately authorize version/deployment. At authoring time the new checks are pending. No production operations or deployment.
