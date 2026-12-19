// The cabinet's facts, statements and opening balances use the server's UTC
// ledger day, not the browser's locale day. A date shown is not a timestamp.
const formatter = new Intl.DateTimeFormat("sv", {dateStyle:"short", timeZone:"UTC"});
export const cabinetDay = days => formatter.format(Date.now() + (days ?? 0)*86_400_000);
