-- An in-person terminal is independent of online acquiring and of other locations.
ALTER TABLE reservation_locations ADD COLUMN terminal_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE orders
  DROP CONSTRAINT orders_payment_method_check,
  DROP CONSTRAINT orders_payment_status_check,
  ADD CONSTRAINT orders_payment_method_check CHECK (payment_method IN ('cash','card','crypto','terminal')),
  ADD CONSTRAINT orders_payment_status_check CHECK (payment_status IN ('CASH_PENDING','TERMINAL_PENDING','PAID','FAILED','REFUNDED')),
  ADD CONSTRAINT orders_terminal_status_check CHECK (
    (payment_status <> 'TERMINAL_PENDING' OR payment_method = 'terminal')
    AND (payment_method <> 'terminal' OR payment_status <> 'CASH_PENDING')
  );
