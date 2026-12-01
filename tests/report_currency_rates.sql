-- Synthetic ruble quotes for an exact-day cross rate and a later partial quote.
INSERT INTO cbr_exchange_rates (effective_on, currency, nominal, value_rub) VALUES
    ('2004-02-29', 'KZT', 100, 25),
    ('2004-02-29', 'USD', 1, 7),
    ('2004-03-01', 'KZT', 100, 26);
