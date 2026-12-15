# CFIN-06G: ordered composed strategies

A typed strategy contains fixed manual future amendments, an optional
chronological refinance chain, and an optional final budget allocation.
Fixed amendments are applied to the contractual terms first; exact
payoff quotes must match the amended dates and accrued interest. Reject
manual changes at or after a full closure. Each successor can have its
own explicit future rate terms. All settlements are validated by the
existing engine before automatic allocation. The latter starts strictly
after the last fixed prepayment or refinance settlement and recycles
only the post-chain regular calendar, not the freed payments from an
earlier strategy. It can select surviving original loans or successor
contracts. Never silently reorder, duplicate an internal transfer, or
reuse an earlier budget. Dates before that boundary remain identical.
Preserve the original fact date and opening positions in the final
projection, retag all internal refinance legs, and calculate external
cash and effective rates once. Existing independent editors and
incompatible legacy top-level requests retain their behavior.
