ALTER TABLE orders ADD COLUMN pickup_location_code text NOT NULL DEFAULT ''
  CHECK (pickup_location_code IN ('', 'telep', 'podbara'));

-- All pickup orders before location selection used the original Telep point.
UPDATE orders SET pickup_location_code = 'telep' WHERE fulfillment_type = 'pickup';
