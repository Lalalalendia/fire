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

## First recorded acceptance evidence — 2026-12-19

- BOND-05 head `0e0f31631b7d363772ef898f4739e6fae88dea5b`: rules and all four CI jobs SUCCESS, runs 50430319740 and 50430319876.
- BOND-06 head `cce0709ff85bc9a760ceec9ab3cb4361989044f3`: container job 155603221554 in run 50430716329 SUCCESS. All seven historical purchase inputs, 48 basket-oracle cases and 48 target-minimality cases passed. Existing loan oracle checked 360 schedules, 3475 regular and 2152 extra payments, zero discrepancies reported.
- Resource marker BOND_06_RESOURCE_ACCEPTANCE: 4 vs 400000 securities, 60 dates in both, 13012 vs 13387 response bytes; 1440 direct strategy rows, 1896224 bytes; direct latency 30.217 ms. Three bursts of four requests: six accepted and six controlled HTTP 429; p95 22.215 ms across all responses, not successful-request-only. Readiness stayed available. Process VmHWM 23968 KiB, VmRSS 21652 KiB; docker stats is an idle snapshot, not peak CPU. These are CI measurements, not production capacity guarantees.
- Visual inspection of BOND-05 artifact 17285787918 (375 and 1440 widths) showed mortgage checkbox controls incorrectly occupying a separate wide row. Reuse the existing inline-field design and label semantics. Add geometry assertions at both viewport widths and dedicated result screenshots; distinguish an unlimited purchase budget from an unknown monetary value. The revised UI still requires CI.
- The full BOND-06 branch descends from main `cecc608342335d9e5d2358cea306ecb2b61a9164` (0 behind, 40 ahead before this patch). All five component implementation PRs passed their own checks. Prefer one final integration PR to main containing the reviewed stacked history, keeping component PRs available until the final acceptance; this avoids intermediate partial releases. Deployment remains separately gated. At this checkpoint the BOND-06 cabinet/backup run was still in progress.

## Final integrated acceptance and release candidate — 2026-12-19

PR #172 head `4e72c724f493b2b2f5c3651749b85fe6692dc3d2`: repository rules run 50431687734 and CI run 50431687755 both SUCCESS, all five jobs passed. Final container job 155606494828 confirmed seven historical purchases, 48+48 independent inverse cases and 360 loan schedules (3475 regular, 2152 extra payments, zero discrepancies). The final resource marker reported 60 dates, 4 vs 400000 securities, 13012 vs 13387 bytes, 1440 strategy rows, 1896224 bytes; direct latency 12.414 ms, seven accepted and five controlled HTTP 429 responses, mixed-response p95 17.908 ms; VmHWM 23096 KiB, VmRSS 20736 KiB. These are isolated CI observations. Final cabinet job 155606494850 verified browser flows at 375/1440, seed and real pg_restore, immutable definitions, archived positions, basis, cash, mortgage and reverse calculation, owner isolation and export invariance. Artifact 17287280272 was visually reviewed; checkbox geometry corrected.

Integrated via merge commit `ed01d865acd845fbf069bb4dad8674851fafca98`, identical tree to accepted head. Intermediate implementation heads are ancestors of main; roadmap content is identical. Main push run 50433622827 must also pass. Release candidate 0.1.17 changes workspace/local package versions and documentation only, keeping the tested calculation code intact.

Deployment gate: Render fire-preview has manual deployment; current live deployment is 0.1.16 (cecc6083). The account has a free test PostgreSQL expiring 2026-12-31. Verify the actual configured database and a restorable backup before deploying a migration-bearing release. Do not migrate, upgrade the plan, replace the database, or write test records to the deployed service as part of release preparation. After release CI and explicit rollout, verify /ready and /api/v1/version, and use only read-only guest checks against the live service. No deployment or production database operations performed at this checkpoint.
