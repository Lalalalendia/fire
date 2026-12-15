# SIT-09: relationship explorer

The cabinet's graph is a read-only projection of the selected situation
composition revision and date. It renders active dated relationships with
arrows showing the stored source-to-target orientation. Members outside the
date are excluded; the global active-edge table remains available even
when a local relationship filter is selected. Every active record can be
chosen as the focus. Incoming and outgoing neighbors are separated, and
large neighborhoods are paged in groups of 12, with no silent truncation
of the relationship table. Clicking or keyboard-activating a neighboring
node moves the focus.

Portfolio/margin and distributed-loan/bank bindings may be shown as
dashed structural edges. They represent current metadata returned by the
authorized snapshot, not historical contract evidence; they are distinct
from declared economic relationships. No ownership shares, amounts, cash
movements, or payments are inferred from graph topology. The view makes
no API writes and never changes the composition revision.

The real cabinet browser test exercises a dated financing relationship
at 375 and 1440 px, checks arrow direction, keyboard navigation, filtering,
expiry at the exclusive end date, historical composition, and unchanged
revision after interacting with the graph. The graph lives in an
internally scrollable region with an accessible text table. The user can
still use the existing date and revision selectors.
