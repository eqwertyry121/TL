ALTER TABLE staff ADD COLUMN kitchen_locations text[] NOT NULL DEFAULT ARRAY['telep','podbara']
  CHECK (cardinality(kitchen_locations) BETWEEN 1 AND 2 AND kitchen_locations <@ ARRAY['telep','podbara']);

CREATE TABLE location_delivery_settings (
  location_code text PRIMARY KEY CHECK (location_code IN ('telep','podbara')),
  enabled boolean,
  fee_minor integer CHECK (fee_minor >= 0),
  minimum_minor integer CHECK (minimum_minor >= 0),
  prep_minutes integer CHECK (prep_minutes BETWEEN 5 AND 180),
  open_time time NOT NULL DEFAULT '00:00',
  cutoff_time time NOT NULL DEFAULT '23:59',
  CHECK (open_time < cutoff_time)
);
INSERT INTO location_delivery_settings(location_code, enabled)
VALUES ('telep', NULL), ('podbara', false);

ALTER TABLE orders ADD COLUMN dispatch_address_snapshot text NOT NULL DEFAULT '';
UPDATE orders o SET dispatch_address_snapshot=l.address
FROM reservation_locations l WHERE l.code=o.menu_location_code AND o.fulfillment_type='delivery';
CREATE INDEX idx_orders_location_active ON orders(menu_location_code, fulfillment_type, fulfillment_status, pickup_at);
