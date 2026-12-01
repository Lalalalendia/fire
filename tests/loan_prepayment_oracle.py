"""Verify the served schedule with daily fractions and integer cents."""

import calendar
import json
import os
import random
from bisect import bisect_right
from datetime import date, timedelta
from decimal import Decimal
from fractions import Fraction
from urllib.error import HTTPError
from urllib.request import Request, urlopen


ORIGIN = os.environ.get("FIRE_TEST_ORIGIN", "http://127.0.0.1:8080")
DAY = timedelta(days=1)
REGULAR = "regular"
TERM = "reduce_term"
PAYMENT = "reduce_payment"


def round_cents(value):
    return int(value + Fraction(1, 2))


def money(cents):
    return {"amount": f"{Decimal(cents) / 100:.2f}", "currency": "RUB"}


def cents(value):
    assert value["currency"] == "RUB"
    return int(Decimal(value["amount"]) * 100)


def installments(first, count):
    for offset in range(count):
        year, month = divmod(12 * first.year + first.month - 1 + offset, 12)
        month += 1
        yield date(year, month, min(first.day, calendar.monthrange(year, month)[1]))


def shifted(day, direction):
    while direction and day.weekday() > 4:
        day += DAY * direction
    return day


def schedule(case):
    issue, due, debit, cutoff, as_of, principal, rates, basis, annuity, extras = case
    rate_dates = sorted(rates)
    rate_values = [Fraction(rates[day]) / 100 for day in rate_dates]

    def rate_on(day):
        return rate_values[bisect_right(rate_dates, day) - 1]

    def daily_basis(day):
        return 366 if basis and calendar.isleap(day.year) else 365

    last = max(as_of, due[-1], debit[-1])
    accrued_factors = {issue: Fraction(0)}
    basis_factors = {issue: Fraction(0)}
    for elapsed in range(1, (last - issue).days + 1):
        day = issue + DAY * elapsed
        weight = Fraction(1, daily_basis(day))
        accrued_factors[day] = accrued_factors[day - DAY] + rate_on(day) * weight
        basis_factors[day] = basis_factors[day - DAY] + weight

    def factor(start, end):
        return accrued_factors[end] - accrued_factors[start]

    def forecast(start, end, rate):
        return (basis_factors[end] - basis_factors[start]) * rate

    def level_payment(balance, carry, today, accrual, upcoming):
        if not annuity:
            return round_cents(Fraction(balance, len(upcoming)))
        rate = rate_on(today)
        first = 1 + accrual + forecast(today, upcoming[0], rate)
        discount = 1 / first
        present = discount
        for start, end in zip(upcoming, upcoming[1:]):
            discount /= 1 + forecast(start, end, rate)
            present += discount
        return round_cents((balance + carry / first) / present)

    def final_date(balance, carry, today, payment, upcoming):
        rate = rate_on(today)
        for start, end in zip([today, *upcoming], upcoming):
            interest = carry + round_cents(balance * forecast(start, end, rate))
            if annuity:
                balance -= max(0, payment - interest)
                carry = max(0, interest - payment)
            else:
                balance -= payment
                carry = 0
            if balance <= 0:
                return end
        return upcoming[-1]

    events = [(day, REGULAR, None, index) for index, day in enumerate(cutoff)]
    events += [(day, mode, amount, None) for day, mode, amount in extras]
    events.sort(key=lambda event: (event[0], event[1] != REGULAR))
    remaining = principal
    carry = total_interest = 0
    maturity = cutoff[-1]
    since = issue
    regular_due = level_payment(principal, 0, issue, Fraction(0), cutoff)
    through, snapshot_principal = issue, principal
    paid_interest = booked_interest = paid_principal = 0
    scheduled, extra_rows = [], []
    for day, mode, offered, index in events:
        regular = mode == REGULAR
        if regular and (day > maturity or not remaining and not carry):
            continue
        upcoming = [end for end in cutoff if day <= end <= maturity]
        accrual = factor(since, day)
        changed = any(rate_values[i - 1] != rate_values[i] and since < start <= day
                      for i, start in enumerate(rate_dates) if i)
        if annuity and changed and len(upcoming) > 1:
            regular_due = level_payment(remaining, carry, day, accrual, upcoming)
        opening = remaining
        earned = round_cents(remaining * accrual)
        total_interest += earned
        carry += earned
        if regular:
            if day == maturity:
                offered = remaining + carry
            elif annuity:
                if regular_due < carry:
                    return None
                offered = min(remaining + carry, regular_due)
            else:
                offered = min(remaining, regular_due) + carry
        interest_paid = min(offered, carry)
        principal_paid = min(offered - interest_paid, remaining)
        carry -= interest_paid
        remaining -= principal_paid
        if regular:
            scheduled.append((due[index], debit[index], since, day, rate_on(day), opening,
                              offered, principal_paid, interest_paid, remaining))
        else:
            extra_rows.append((day, mode, since, rate_on(day), opening, offered, principal_paid,
                               interest_paid, remaining, carry, offered - principal_paid - interest_paid))
            upcoming = [end for end in upcoming if day < end]
            if principal_paid and upcoming and mode == TERM:
                maturity = final_date(remaining, carry, day, regular_due, upcoming)
            if principal_paid and upcoming and mode == PAYMENT:
                regular_due = level_payment(remaining, carry, day, Fraction(0), upcoming)
        if (debit[index] if regular else day) <= as_of:
            paid_principal += principal_paid
            paid_interest += interest_paid
        if day <= as_of:
            through, snapshot_principal = day, remaining
            booked_interest += earned
        since = day

    due_interest = max(0, booked_interest - paid_interest
                       + round_cents(snapshot_principal * factor(through, as_of)))
    assert remaining == carry == 0, case
    return scheduled, extra_rows, total_interest, principal - paid_principal, due_interest


def check(case, direction, scheduled_cutoff):
    issue, due, _, _, as_of, principal, rates, basis, annuity, extras = case
    body = {
        "principal": money(principal), "annual_percent": rates[issue],
        "issued_on": issue, "first_payment": due[0], "months": len(due), "as_of": as_of,
        "rate_changes": [{"effective_on": d, "annual_percent": r}
                         for d, r in rates.items() if d != issue],
        "day_count": "actual_by_calendar_year" if basis else "actual_365_fixed",
        "kind": "annuity" if annuity else "equal_principal",
        "calendar": {"convention": {-1: "preceding", 0: "unadjusted", 1: "following"}[direction],
                     "accrual_cutoff": "scheduled_date" if scheduled_cutoff else "debit_date"},
        "prepayments": [{"date": d, "amount": money(amount), "mode": mode}
                        for d, mode, amount in extras],
    }
    expected = schedule(case)
    request = Request(ORIGIN + "/api/v1/tools/loan-schedule",
                      data=json.dumps(body, default=date.isoformat).encode(),
                      headers={"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=5) as reply:
            actual = json.load(reply)
    except HTTPError as error:
        assert expected is None and error.code == 422, (body, error.read())
        return 0, 0, False
    assert expected is not None, body

    def day(row, key):
        return date.fromisoformat(row[key])

    def amounts(row, *keys):
        return tuple(cents(row[key]) for key in keys)

    def rate(row):
        return Fraction(row["annual_percent_at_cutoff"]) / 100

    scheduled = [(day(row, "scheduled_on"), day(row, "date"), day(row, "accrual_start"),
                  day(row, "accrual_through"), rate(row),
                  *amounts(row, "opening_principal", "payment", "principal", "interest", "remaining"))
                 for row in actual["payments"]]
    prepayments = [(day(row, "date"), row["mode"], day(row, "accrual_start"), rate(row),
                    *amounts(row, "opening_principal", "amount", "paid_principal", "paid_interest",
                             "remaining_principal", "remaining_interest", "excess"))
                   for row in actual["prepayments"]]
    observed = (scheduled, prepayments,
                *amounts(actual, "total_interest", "outstanding_principal", "accrued_interest"))
    assert observed == expected, (body, observed, expected)
    assert sum(row[7] for row in scheduled) + sum(row[6] for row in prepayments) == principal, body
    assert sum(row[8] for row in scheduled) + sum(row[7] for row in prepayments) == observed[2], body
    return len(scheduled), len(prepayments), True


def main():
    randomizer = random.Random(134599)
    regular_rows = extra_rows = accepted = rejected = 0
    for index in range(360):
        issue = date(randomizer.choice([1999, 2000, 2023, 2024, 2099, 2100, 2399, 2400]),
                     randomizer.randint(1, 12), randomizer.randint(12, 28))
        first = issue + DAY * randomizer.randint(20, 42)
        due = list(installments(first, randomizer.randint(2, 24)))
        direction = index % 3 - 1
        debit = [shifted(day, direction) for day in due]
        scheduled_cutoff = bool(index // 3 % 2)
        cutoff = due if scheduled_cutoff else debit
        end = max(due[-1], debit[-1])
        blocked = {min(a, b) + DAY * n for a, b in zip(cutoff, debit) for n in range(abs((a-b).days))}
        choices = [d for d in debit if d not in blocked]
        random_day = lambda: issue + DAY * randomizer.randint(0, (end - issue).days)
        principal = randomizer.randint(50_000, 30_000_000)
        rates = {issue: randomizer.choice(["0", "0.00000005", "4.24", "12", "31.70000001"])}
        for _ in range(index % 7):
            day = randomizer.choice([*cutoff, random_day()])
            if day > issue:
                rates[day] = randomizer.choice(["0", "7.125", "15", "26", "35.10000003"])
        extra_days = [d for d in [random_day() for _ in range(5)] if d not in blocked]
        extra_days += [randomizer.choice(choices)] * (index % 3)
        randomizer.shuffle(extra_days)
        extras = [(day, randomizer.choice([TERM, PAYMENT]),
                   randomizer.choice([1, 499, principal // 10, principal // 4, principal + 100_000])
                   if index % 4 == 0 else randomizer.randint(1, principal // 6))
                  for day in extra_days]
        as_of = randomizer.choice([issue, end + DAY, *cutoff, *debit, *extra_days, random_day()])
        case = (issue, due, debit, cutoff, as_of, principal, rates,
                bool(index // 5 % 2), bool(index % 2), extras)
        regular_count, extra_count, passed = check(case, direction, scheduled_cutoff)
        regular_rows += regular_count
        extra_rows += extra_count
        accepted += passed
        rejected += not passed
    print(f"Loan oracle: {accepted} schedules, {regular_rows} regular payments, "
          f"{extra_rows} extra payments, {rejected} matching validation errors.")


if __name__ == "__main__":
    main()
