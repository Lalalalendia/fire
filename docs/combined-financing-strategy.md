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

The cabinet can extend a live manual or refinance comparison without
discarding its fixed assumptions. Show the allocation boundary and
only surviving contracts; preserve standalone editor behavior. The
integrated oracle changes a 1200 loan from 0% to 36.5%, settles 600
principal and 2.40 interest after two days, then settles the remaining
600 and 0.60 interest together with the 602.40 successor into 1203.
The next 601.50 extra payment shortens the final zero-rate loan.
With 30 fees and another 2400 zero-rate loan, total future cash is
3633 against original 3600. Internal transfers are not cash.
The joint scenario adds a card repayment comparison, property
decline of 1000, income cut/delay of 200, and 60.15 additional
generated payment expense. Independently check both account
balances, unchanged financial records, and exact saved result.
