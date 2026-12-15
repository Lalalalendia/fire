# CFIN-06D: compose verified existing-product scenarios

A CFIN alternative can now be combined with independent existing-property,
loan, portfolio/margin and distributed-loan amendments in the same SITUATION
cash projection. The existing per-product models, exact source checks,
baseline token, gross legs, currency/account isolation, and conservative
reserves remain authoritative. No new debt calculation for margin or
distributed loans is invented in CFIN.

A loan identifier in the CFIN original or hypothetical successor set may
not also occur in another existing-product amendment. Every CFIN baseline
plan must still exist after the other adapters run, even when its CFIN
cash schedule would not change. This prevents a distributed or brokerage
adapter from consuming the same original cash payment. Manual changes
and unrelated hypothetical new products remain incompatible with CFIN.
Each adapter claims generated identities through the existing common set.

In the scenario cabinet, select an immutable saved CFIN alternative for
the same as-of and composition revision. Assign an account per successor.
The server recalculates the CFIN preview, checks both tokens, and returns
one per-account liquidity forecast with separate product effects. Saved
SITUATION scenarios retain all assumptions.

Fixtures cover separate mortgage/asset valuation and portfolio/margin
scenarios, exact independent cash account totals, duplicate loan rejection
and immutable saved results. Additional manual debt exposures still
require explicit schedules; no repayment principal, APR or grace period
is inferred from a credit-card balance.

A distributed borrower fixture additionally shares one cash account
between the ordinary and distributed loans. The baseline and alternative
respect their gross amounts and participant-held reserve. Attempting to
substitute the ordinary loan's equal-value, equal-date plan for the
distributed bank plan is rejected. Mobile and desktop browser tests
attach a saved calculation through the existing SITUATION scenario UI.
