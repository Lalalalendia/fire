# Distributed loan statement import (DIST-07)

This package depends on the persistent distributed loan storage (DIST-02).
It adds independent evidence of bank payments, not new ledger postings.
No bank API or statement authentication is performed by FIRE.

## Import

POST /api/v1/cabinet/distributed-loans/{id}/statement-payments

An authenticated request contains the current revision, a source_ref
(1–120 characters) and input in either normalized JSON or UTF-8 CSV:

```json
{
  "revision": 1,
  "source_ref": "Statement for January",
  "input": {
    "format": "json",
    "rows": [{
      "external_id": "bank-payment-001",
      "date": "2026-01-11",
      "principal": {"amount": "194246.57", "currency": "RUB"},
      "interest": {"amount": "11506.85", "currency": "RUB"}
    }]
  }
}
```

For CSV, send input: {"format":"csv","csv":"..."}.
Use exactly the header and column order shown below; commas, dot decimal
separator, ISO dates, supported FIRE currency, quoted IDs where necessary.

```csv
external_id,date,principal,interest,currency
bank-payment-001,2026-01-11,194246.57,11506.85,RUB
```

The stable external_id must come from the bank and identify the same
principal/interest application across overlapping files. It is scoped
to one loan, limited to 128 UTF-8 bytes, and must not contain control
characters or leading/trailing whitespace. Do not generate IDs from
amount/date alone: separate same-day payments can be identical. Bank
formats that lack a reliable identity require a separate reviewed adapter.

Each batch is limited to 200 rows (CSV also to 128 KiB). Negative, zero-total,
wrong-currency, subminor-unit, pre-opening and malformed amounts or dates
are rejected. Future relative to the calculation snapshot is allowed:
an actual statement may contain events not yet recorded in FIRE. This
does not verify that those events have really happened.

The entire batch is atomic. Reusing an ID with equal typed amounts and
date is a no-op (including equivalent decimal scales); the first source
reference is retained. A conflicting payload or repeated ID within a
batch rejects the entire batch. Concurrent requests and revision updates
are serialized by the distributed loan row lock. Response: revision,
inserted, duplicates.

## Matching

GET /api/v1/cabinet/distributed-loans/{id}/statement-payments
optionally accepts revision and after (external_id cursor). Default is
current revision; page size 100. Read uses a repeatable-read transaction.

Candidates match the exact date, principal, interest and currency against
bank payment entries in the selected calculation snapshot. Status:
matched, candidate, ambiguous, occupied, unmatched. A single available
candidate is not proof of identity, especially when another imported
row could match the same payment. All matches require explicit review.

POST /api/v1/cabinet/distributed-loans/{id}/statement-matches:
{"revision":1,"external_id":"bank-payment-001","payment_index":0}

The index is zero-based within that immutable revision. The current
revision is required for confirmation. Exact components must match.
One imported row may match at most one payment per revision, and each
payment can be matched at most once in that revision. Repeating the same
confirmation is idempotent; another mapping conflicts. Old matches remain
readable after changes, but a new revision starts without confirmations.
No automatic carry-forward, insertion of unmatched financial events,
correction/reversal workflow or splitting/combining rows is implemented.
A matching statement does not validate participant funding attribution.

Profile isolation and origin checks follow the existing cabinet API.
Both new tables are included in export. Import and matching do not modify
the calculation revision, ledger operations, balances, or bank settings.

## Further work

Bank-specific CSV/XLSX/PDF adapters, stable references on actual payment
events, review of unmatched rows with explicit allocations, and operator
UI are separate work. The universal format is a starting point, not
compatibility with arbitrary bank exports.
