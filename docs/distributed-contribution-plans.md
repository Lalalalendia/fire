# Distributed contribution plans (DIST-10B)

An individual contribution plan is a calendar of agreed total cash
receipts, not a second loan or a bank amortization schedule. Each entry
contains a non-borrower participant ID, a due date and a positive amount
in the loan currency. The plan has an explicit common starts_on date;
there may be up to 512 entries and at most one entry per person/date.
A future start date is supported. Dates must be within the loan horizon.

The report counts only actual recorded receipts on or after starts_on,
less refunds on or after starts_on, through the saved financial as-of
date. It includes all of that participant's cash receipts, including
money later used for bank payments, advance reimbursement or internal
interest. It does NOT certify that a bank payment was made, that an
obligation was settled on time, or that a transfer was intended for a
specific installment. Use a start date and agreed total contribution
amounts consistent with this policy. No separately earmarked receipt
categories are modeled.

Nonnegative net receipts cover that participant's oldest plan entry
first, then later entries, including future installments. Excess is
shown separately. Refunds reduce coverage on recalculation; if refunds
exceed in-period receipts (e.g. refund of a pre-period receipt), a signed
net received and positive refund deficit are shown; coverage never goes
negative. No other participant's money or the borrower's advances are
used to cover a participant's plan. Coverage is a cumulative measure at
the snapshot, not an on-time-payment assessment.

Remaining amounts due before the snapshot are overdue at the snapshot;
amounts due on it are due but not yet overdue. The later reference date
allows due-today, seven-day and deadline-passed-unverified reminders
without inventing later receipts. A stale snapshot is explicitly shown.

Owner GET/POST /api/v1/cabinet/distributed-loans/{id}/contribution-plan
supports optional on=YYYY-MM-DD for GET. Response contains
financial_revision, plan_revision (0 if absent), plan and report.
POST accepts financial_revision, plan_revision and plan. Both revisions
must match the current state; the loan row lock serializes changes.
Each save appends an immutable plan revision linked to the financial
revision then in force. A financial revision change does not discard the
plan; it is recalculated from the latest validated cash history. An
explicit empty entries list clears the active schedule while keeping
its previous versions in owner export. No financial revisions or general
ledger events are created by plan writes.

Recipient GET /api/v1/cabinet/shared-distributed-loans/{access_id}/contribution-plan
requires an accepted, non-revoked grant. The server calculates only the
participant's own schedule and explicitly projects its totals and rows.
There is no owner plan version, another participant's identifier or
schedule, bank evidence, or write route. No schedule is disclosed if that
participant has no entries.

The cabinet supports manual dated entries and monthly series of up to
60 months per action. The series uses the initial day of month as the
anchor, clamped to the last day in shorter months (e.g. Jan 31, Feb 28,
Mar 31). The generated dates are explicit editable entries; there is no
background recurring job. Saving requires an explicit confirmation for
an empty schedule. Both cabinets show the report, and a denied participant
request clears private details. No email, Telegram or push delivery.

Core tests cover receipt conservation, no cross-funding, refund deficit,
advance coverage, future start, stale deadlines and validation. API
tests cover optimistic and concurrent saves, latest financial revision,
recipient isolation, revocation and export. Browser tests exercise
monthly date generation, owner save and participant display.
