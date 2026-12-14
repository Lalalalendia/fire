# Financial situations (SIT-01/02)

A situation is a private, versioned financial composition in one FIRE
profile. It groups existing financial objects (including nested margin
objects), local directory people and distributed loan records. People
are financial participants, not required site users. Sharing a
distributed loan remains optional and does not share the situation.

The situation itself holds no duplicated financial settings, valuations,
cash or debts. References can occur in multiple situations. Membership
is unique per (kind, id) within a revision. Up to 128 references are
supported per revision. Each has an inclusive valid_from and optional
exclusive valid_until. Both must respect the situation's starts_on.
One continuous participation interval per record is supported in this
initial version; a new situation revision may change that interval.
Archived products and people remain referable for historical purposes.
The catalog and member display use current source names, archive status,
revisions and links, not historical source settings.

SIT-01/02 only determines composition on a selected calendar date.
It does not calculate the financial balance, claim value or liquidity.
In particular, a bank object and its distributed loan, or a portfolio
and its margin debt, can appear in the same composition. The future
consolidation engine must identify the underlying obligation once.
Membership dates are not dates of financial operations.

## API

- GET /api/v1/cabinet/situations?after=UUID: paginated current definitions.
- POST /api/v1/cabinet/situations: {id, definition}.
- GET /api/v1/cabinet/situations/{id}?on=YYYY-MM-DD: current composition.
- POST /api/v1/cabinet/situations/{id}: {revision, definition}.
- GET /api/v1/cabinet/situations/{id}/revisions?after=number.
- GET /api/v1/cabinet/situations/{id}/revisions/{revision}?on=YYYY-MM-DD.
- GET /api/v1/cabinet/situation-catalog?kind=object|person|distributed_loan&after=UUID.

Definition fields: label, description (optional, at most 2000 characters),
starts_on, archived (optional), members. Member fields: kind, id,
valid_from, valid_until (optional/null). The server assigns revisions;
updates must specify the current revision, serialized under a row lock.
Writes append a complete new definition; previous versions are retained.
The default viewing date is current UTC date. All routes require the
owner's session; writes require the existing same-origin protection.
Generated typed foreign keys enforce that every reference belongs to
the same profile; invalid batches roll back atomically. Export includes
situations, revisions and member references, without derived FK columns.

The cabinet tab supports create, edit, archive, choose existing records,
select a viewing date and read prior revisions. To create a missing
financial product or local person, use the existing corresponding
cabinet section, then return to the situation. No new profile or
invitation is needed. There are no situation-level sharing permissions.

## Next stages

SIT-03: explicitly typed dated links (collateral, financing,
repayment allocation, transfer), validation of endpoint kinds and scope.
SIT-04: unify actual source events into a chronological read model.
SIT-05: consolidate assets, liabilities, receivables and cash with
deduplication and data quality flags, separating legal versus economic
ownership. SIT-06: cash flow and liquidity. SIT-07: isolated scenario
branches, no writes to actual history. SIT-08: risk stress tests.
SIT-09: visual relationship graph. SIT-10: independent end-to-end
acceptance, including distributed loan and refinance integration.
