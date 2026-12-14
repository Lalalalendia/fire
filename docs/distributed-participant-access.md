# Participant access (DIST-09A)

Each participant uses their existing FIRE account, distinct from the
borrower's profile. The borrower selects an eligible non-borrower
economic participant, enters the exact registered login (verified with
the intended recipient separately), and specifies a share label that
contains no confidential information about other people.

The server returns a one-time invitation code generated with the same
cryptographically secure token generator as sessions. Only its SHA-256
digest is stored. The code is valid for seven days, and can be redeemed
only by the targeted authenticated account. Codes must be sent privately,
not in URLs. A code is shown only in the creation response; do not persist
or log it. Acceptance removes its digest atomically. One live access per
participant and per recipient is allowed within a loan. An expired
unaccepted invitation can be replaced; an accepted grant must be
explicitly revoked before replacement.

Owner endpoints:

- GET/POST /api/v1/cabinet/distributed-loans/{id}/access
  (POST: participant_id, recipient_login, share_label;
   GET: after UUID cursor, 100 rows per page).
- POST /api/v1/cabinet/distributed-loans/{id}/access/{access_id}/revoke

Recipient endpoints:

- POST /api/v1/cabinet/shared-distributed-loans/accept (code)
- GET /api/v1/cabinet/shared-distributed-loans (after UUID cursor)
- GET /api/v1/cabinet/shared-distributed-loans/{access_id}

Recipient responses are constructed from an explicit server-side
allowlist. Only the individual's original share, allocated bank balance
and interest, direct reimbursement debt, private interest, deadlines,
received/refunded/unapplied money, and own payment history are exposed.
Bank allocations show the participant-funded and borrower-funded
components separately. No whole-loan balance, owner cash flow, other
participant identity, bank statement, raw calculation terms, internal
loan UUID, revision history or general ledger is returned. The share
label is separately specified by the owner.

Read endpoints use the latest saved calculation and are not an
independent real-time bank balance. The recipient cannot write financial
events, change agreements, run whole-loan projections, or access the
owner's cabinet. Session authentication and same-origin write checks are
the existing cabinet protections. Revocation immediately denies subsequent
reads, but cannot erase information already viewed or copied. Revoked
grants remain in the owner's access history. Export includes only
owner-scoped grant metadata, never a code or token hash. The existing
recipient profile export does not include any owner calculation.

The participant projection supports the legacy interest-free model and
new private agreements. It does not expose a generated personal future
amortization schedule; that requires an agreed participant payment plan.
No new independent authentication system or payment initiation is added.
## Cabinet UI (DIST-09B)

The credit detail contains a participant access panel. A grant requires an
active non-borrower participant, the exact recipient login, and a distinct
recipient-visible label. The code is displayed once, with a manual select
and hide control. It is not stored in local storage, URLs or browser
history. The list shows pending/accepted/expired/revoked status; revocation
requires an explicit checkbox and submission.

The same Credits overview contains the recipient's shared loans and
invitation redemption form. The recipient can refresh and view their own
balances, cash movements, bank payment funding and private agreements.
No owner controls or whole-loan forecast are provided for a shared loan.
On refresh the previous personal detail is removed before requesting the
server; an error clears the old detail and attempts to refresh the list.
Changing sections or signing out clears the private DOM and invalidates
outstanding view requests. Revocation is enforced on subsequent requests,
not pushed in real time, and cannot retract data already viewed.

The browser test uses two independent sessions (desktop owner, mobile
recipient), performs invitation creation, acceptance and revocation via
forms, checks participant-only amounts, section cleanup and refresh after
revocation, and verifies that the financial revision remains unchanged.
A personal future payment plan remains a separate feature.
