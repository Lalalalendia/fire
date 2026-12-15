# SIT-08A: cash-flow sensitivity

A stress case applies to the explicitly selected unexecuted plans of the
already calculated alternative, with the same opening accounts, reserve,
paired transfers and horizon. Up to five cases may be calculated together.
Receipt cuts and expense increases are integer basis points (10,000=100%),
rounded per remaining plan to the nearest minor unit, ties away from zero.
Delay is a calendar-day shift; receipts beyond the horizon are counted
separately from assumed nonreceipt. Overdue receipts already excluded from
the normal forecast cannot be stressed again. IDs must belong to the
selected variant and be unique; no fallback to another person's plan.

The core liquidity projection remains unchanged, including expenses
before receipts on the same day. Individual cash accounts and currencies
cannot cover one another implicitly. The returned stress results are
conditional cash sensitivities only. They do not cancel debt, write down
participant claims, change loan interest, alter security holdings or
execute financial operations. The existing immutable scenario save records
stress assumptions and results with the same baseline token.

The independent test has opening funds 100 and a separate reserve account
1,000. A 300 receipt is cut 50% and delayed beyond the horizon; a 250
expense increases 20%. Closing cash decreases 350: 150 not collected,
150 deferred, 50 additional expense. The stressed account ends at -200
while the pooled currency balance stays positive at 800. The real cabinet
test exercises the stress form on 375 and 1440 px. Capital impairment,
automatic contract repricing and portfolio/margin risk remain distinct
scenario effects rather than being inferred from delayed cash.
