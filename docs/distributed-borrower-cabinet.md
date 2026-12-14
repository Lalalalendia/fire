# Distributed loan borrower cabinet (DIST-08A)

The existing authenticated cabinet includes the Credits tab (#distributed).
It is loaded on demand, reuses the cabinet session and directory, and
clears rendered private data on logout or workspace refresh.

The initial UI supports choosing an existing active bank loan, the legal
borrower and any number of positive participant shares within the core
limit. Exact decimal shares must sum to the original principal. Creation
starts at the original balance date with no previous payments or opening
accrued interest. Existing credit terms are not automatically copied from
the bank object; they must be entered and checked against the contract.

The detail screen displays dated bank balances, personal claims,
participant funds, overdue private advances and individual obligations.
Operators can record receipts/refunds, reimbursements of personal advances,
and move the calculation date forward. Existing histories are preserved in
revision snapshots. The UI currently does not edit past operations or
allow backdated events; those require a separate reviewed correction flow.

For a bank payment, enter the available funds of each participant, the
borrower's personal contribution and optionally its target participant.
The server returns the allocation preview. A separate confirmation form
requires the actual bank principal and interest components to match
exactly and an explicit acknowledgement of the completed bank operation.
A preview alone never writes a revision. The save uses the expected
revision; a conflict or uncertain save result causes a read of the current
state before another edit.

The screen can record bank-balance evidence scoped to the current
revision, view earlier snapshots, set explicitly agreed interest and
deadlines for a previously unconfigured personal advance, and record
payments of private interest using participant funds. No automatic
contract or private-interest-rate assumptions are made.

The forecast form compares one future payment with and without the
additional owner contribution, with the same hypothetical receipts and
horizon. The server supports longer explicit plans; the first UI does not
yet edit those plans or generate a complete contractual schedule.

All monetary calculations are performed by the server, except exact
minor-unit share validation and component equality checks in the browser.
There is no bank transfer, external API access, general ledger posting or
capital-summary change caused by these records.

Browser integration tests use both a narrow 375px and a 1440px viewport.
They exercise real API operations through the forms, rejection of a wrong
bank split, no-write forecast, historical revisions, session cleanup and
reopening the persisted credit. Existing people and bank objects are
seeded as fixtures only.

The statement panel (DIST-08B) accepts a normalized UTF-8 CSV or a JSON
array of DIST-07 payment rows with money amounts represented as strings.
The browser enforces the 64 KiB HTTP request limit including JSON overhead;
the server enforces the 200-row limit and validates IDs and exact components.
Each imported operation is displayed with its source and matching status.
An explicit selection and confirmation are required even for one candidate.
Confirmation is tied to the current revision; paging uses the same revision.
A new revision requires a new match; prior bank evidence is retained.
Import and matching never create or change financial events.

Participant login, full multi-period schedules, notifications,
refinancing, bank-specific statement adapters and correction workflow
remain future work.
