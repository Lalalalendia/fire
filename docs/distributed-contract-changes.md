# Distributed loan contract changes (DIST-11A)

The authenticated owner-only endpoint
POST /api/v1/cabinet/distributed-loans/{id}/contract-preview
accepts the current financial revision, kind ("rate" or "refinance"),
and a request object. Both previews are read-only and use one saved
financial snapshot. Stale revision requests conflict. Participants
cannot access this endpoint even with a valid sharing grant.

## Rate change in the same contract

For kind=rate, request contains change (effective_on, annual_percent)
and horizon. The new date must be strictly after the saved evaluation
date and every previously recorded rate change, and at or before the
comparison horizon. This is an append-only preview, not a way to rewrite
a past change. The existing original APR, loan opening terms, payment
history and private agreements remain intact. The new APR applies from
the effective date inclusive under the existing bank interest convention.

The response contains the proposed terms and old/new bank interest
accrued after the saved as-of date through the horizon, with no future
payments in either scenario. The signed difference may be negative.
All current calculated financial balances must remain exactly equal.
The cabinet requires explicit acknowledgement of the bank's actual
contract change and saves the proposed terms through the existing
optimistic revision endpoint. Preview itself performs no writes.
Other existing general correction APIs retain their documented behavior;
this package does not remove historical correction permissions.

## Refinance preview

For kind=refinance, request contains refinance_on, horizon,
quoted_payoff (Money), new_annual_percent, new_day_count and
owner_cash_fee (Money). The refinance date cannot precede the saved
snapshot, and the horizon must be strictly later. All dates must fit
the existing loan horizon. The comparison assumes no additional payments
from the snapshot through the horizon, and unchanged recorded old rate
history. The quoted full bank payoff must equal the calculated principal
and accrued interest on the refinance date to the minor unit. FIRE
does not authenticate the quote; reconcile discrepancies before use.

The proposed new loan is same-currency, for the exact old bank payoff,
with the same economic participants and legal borrower. Each person's
old principal and outstanding bank interest become that person's
proposed new principal. Old bank interest is therefore included once,
not added as a separate continuing liability. A personal advance and
private accrued interest remain separate obligations to the owner, and
held participant cash remains unchanged. The new loan proceeds are
not the owner's personal cash, and create no new reimbursement claim.

The owner pays the explicit fee from personal cash; the fee is not
financed or allocated as new participant debt. The response compares
bank interest from the refinance date through the same horizon under
the old bank contract and the proposed new contract. Net savings are
old future interest minus new future interest minus the cash fee.
Pre-refinance bank interest is not counted twice. Private agreement
balances are shown at transition, not forecast through the new contract.
Results are nominal scenario costs, not a full amortization or APR
comparison, net present value, credit-risk estimate, or recommendation.

The cabinet exposes both previews, but cannot yet apply refinancing.
The successor-contract lifecycle requires a separate persisted transfer
event, old contract closure, new bank object linkage, preserved personal
advance history and participant access, and cross-contract conservation.
No money movements, ledger entries, replacement financial objects,
rollover of contribution plans, fees charged to participants, cash-out,
different-currency loans or automated contract execution are implemented.

Tests use exact ACT/365 oracle calculations, verify effective-date
inclusion, signed savings, fee handling, quoted-payoff validation,
personal claims and held cash conservation, revision isolation and
authorization. Browser acceptance exercises both previews and the
explicit prospective rate change.
