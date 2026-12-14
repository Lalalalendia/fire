# Distributed loan obligation calendar (DIST-10)

The calendar is a read-only projection of the latest saved financial
revision. It does not invent a contractual amortization schedule, apply
payments, add penalties or recalculate future interest.

GET /api/v1/cabinet/distributed-loans/{id}/calendar returns owner-visible
private deadlines and the next bank payment from the latest bank check
on the current revision, if supplied. No next payment is inferred from
an older check or revision. A check with a discrepancy remains visibly
marked; the evidence is manually supplied, not authenticated by FIRE.

GET /api/v1/cabinet/shared-distributed-loans/{access_id}/calendar
requires an accepted, non-revoked grant for the requesting profile and
returns only that participant's private obligations. It omits participant
IDs, bank payment amounts, evidence, aggregate cash and other people's
data. Both endpoints accept optional on=YYYY-MM-DD, not earlier than the
saved as-of date and at most 18,300 days later. The default reference date
is max(saved as-of date, current UTC date). The response always distinguishes
the reference date from the saved monetary snapshot.

Private debt with a due date before the snapshot is overdue at the
snapshot. A deadline that passes only after that snapshot is unverified;
amounts are not recalculated and actual payment status is unknown.
Due today, due within the next seven days and scheduled farther ahead
are distinct statuses. Fully settled lots are omitted. Undated balances,
including legacy interest-free claims without agreement records, are
shown separately. No inferred bank installment arrears.

The bank reminder uses the amount and date from the latest observation.
Minimum uncovered by participant cash equals max(next amount minus held
participant funds, zero). It is only an aggregate lower bound, not an
allocation guarantee, an account balance or a claim that the owner must
pay that amount. Participant money remains earmarked; no cross-funding
or automatic use of personal funds. Bank due dates that have passed
require verification against a fresh statement, not an automatic default.

Both cabinets show the calendar on opening a credit and support refresh.
The owner view rejects a newer revision's calendar rather than mixing
revisions. If the recipient's calendar request is denied after revocation,
the displayed personal details are cleared and the access list refreshed.
No push, email, Telegram, background worker, automatic reminders outside
the open cabinet, recurring installment promises or participant-specific
bank schedule are implemented yet. Those require explicit delivery
preferences and a contractual/participant payment calendar.

Tests cover exact date boundaries, legacy/undated debt, stale snapshots,
latest bank evidence, mismatch and minimum funding, revision changes,
privacy and revocation. Browser coverage exercises the two calendar
projections without providing recipients with aggregate bank information.
