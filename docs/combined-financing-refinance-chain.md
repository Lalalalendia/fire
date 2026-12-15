# CFIN-07B: partial and sequential refinancing

Up to eight strictly chronological direct bank settlements, with at
most 32 contracts including all hypothetical successors. Each step
can target existing original or prior successor contracts in its own
single currency. A null mode means exact full payoff; a partial target
requires an amount strictly between accrued interest and gross payoff
and an explicit reduce-term or reduce-payment mode. Interest allocation
is verified against the dated loan engine. The successor principal must
equal the total gross settlement. The old remaining principal is
reported. No cash-out, owner cofunding, FX, or overlapping settlement
and debit/accrual interval is inferred. A full closure cancels old
future terms as in the original implementation; partial refinancing
preserves future terms and rejects an invalid resulting schedule.

At every step compare earlier raw modeled events to ensure the new
settlement does not rewrite preceding contractual history. After the
chain is calculated, validate and mark every internal loan payoff and
successor opening as zero external cash, then reassemble totals, XIRR
and calendar. Preserve the existing single-step interface as a wrapper.
The first integer oracle starts with 1200, partially refinances 600,
then closes both remaining 600 balances into a new 1200 contract;
external payments are exactly 1230 (30 fees), no repeated draw.
Second oracle transfers 100 accrued interest and 1000 principal from
36500 at 10%; balance after capitalization is 36600, no borrower cash
on settlement day. Invalid dates, duplicate identity and invalid
partial amounts are rejected. No writes to financial records.

The cabinet preserves the original one-step editor, adds full/partial
per-target selection and allows appending a later step after a
successful preview. The API accepts a typed chain and saves it via
the existing immutable snapshot contract. Separate strategy: no
simultaneous manual changes or budget allocation until action order
is explicitly defined. Cash forecasting requires an exact mapping
from every hypothetical successor identity to its eligible cash
account; the legacy single-account request is retained. The integrated
fixture tests partial and full settlement, two successor account
assignments, preserved original draws, exact future fees, rejected
missing mappings and reversed dates. Browser test exercises creation
of a next step after an accepted preview.
