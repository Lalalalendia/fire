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

## Confirmed refinancing (DIST-11B)

A separate owner-only POST /api/v1/cabinet/distributed-loans/{id}/refinance
accepts revision, new_bank_object_id, source_ref, confirmed=true, and the
same refinance request used in the preview. It records an already
completed bank transaction, not an instruction to a bank. The new
bank object must be an existing active loan or mortgage in the owner's
profile with the same contractual borrower at the transition date.
Every bank object can belong to at most one distributed contract
throughout its history, including closed contracts.

The entire transition is atomic under the loan row lock. It adds a
financial revision, immutable bank-contract link and explicit refinance
event, and moves the current bank-object pointer. The original shared
loan ID and all person IDs are unchanged. Historical snapshots resolve
the correct bank object for their revision. GET .../{id}/contracts
returns the owner-only chain; export includes its metadata.

The bank replay now partitions ordinary payments by explicit payment
counts. Old contract interest is accrued through the refinance date
inclusive; the new rate and day count accrue from the following day.
Previously confirmed payments on the same day precede the transition;
newly appended same-day payments belong to the successor. Each person's
outstanding bank interest is capitalized into their new bank principal.
The capitalized amount is tracked separately from cash-paid interest,
and the refinance proceeds never create a payment or personal advance.
Cash fees increase owner outflow only. Old scheduled rate changes after
the transition date are dropped from the new terms but retained in the
previous revision. Private-interest agreements keep the original
day-count basis; bank replacements do not change private terms.

The general create/update endpoints cannot introduce, remove or change
confirmed refinance events. Existing bank payments and rate changes
of closed contracts are frozen. The ordinary correction workflow still
applies to the current contract and personal cash history. Up to 32
successive refinances are supported, strictly increasing in date.

Bank statement identities are scoped by contract_index (0 for the
original contract, increasing by one per refinance); previous data is
backfilled to index 0. Import, listing and confirmation default to the
contract current in the selected financial revision. Explicit selection
allows historical contract evidence, but matching is restricted to that
contract's ordinary payment range. Previous matches remain tied to their
original revision. The closing payoff itself is refinance evidence, not
an ordinary participant-funded payment to match. A new bank observation
must be entered for the new financial revision.

Existing participant grants, personal lots, cash, contribution plans,
and receipts persist because the shared loan identity does not change.
Recipients see only their own capitalized bank interest, not the
contract identifiers or other people's amounts. The owner UI offers
confirmation with a new bank object and evidence reference, and a
contract selector for statement imports and review.

General ledger and financial-object balance settings are not altered
automatically: the owner must reconcile the old and new bank objects
separately if they are used elsewhere in FIRE. There is no automatic
archival, external transfer, bank verification, cash-out, different
currency, financed fee, or private-debt capitalization. A completed
refinance is immutable; reversal/correction of that event requires a
separate reviewed workflow.

Acceptance includes multiple refinances, payment continuation, unchanged
personal lots and grants, fee accounting, concurrency, immutable prior
history, identical statement IDs in different contracts, and desktop
and mobile browser confirmation.

Tests use exact ACT/365 oracle calculations, verify effective-date
inclusion, signed savings, fee handling, quoted-payoff validation,
personal claims and held cash conservation, revision isolation and
authorization. Browser acceptance exercises both previews and the
explicit prospective rate change.
