-- "balance_after" stores the running consumed total, not a remaining balance
-- (the ceiling is time-dependent and resolved by the audit engine). Renamed for clarity.
ALTER TABLE core.ledger_entries RENAME COLUMN balance_after TO consumed_after;
