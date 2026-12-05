ALTER TABLE restaurant_schedule
  ADD COLUMN location_code text NOT NULL DEFAULT 'telep' REFERENCES reservation_locations(code),
  DROP CONSTRAINT restaurant_schedule_pkey,
  ADD PRIMARY KEY (location_code, day_of_week);

INSERT INTO restaurant_schedule (location_code, day_of_week, open_time, order_cutoff_time, close_time)
SELECT 'podbara', day, '10:00', '22:00', '22:00' FROM generate_series(0, 6) AS day;
