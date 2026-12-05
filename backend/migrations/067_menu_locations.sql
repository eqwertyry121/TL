ALTER TABLE categories ADD COLUMN location_code text NOT NULL DEFAULT 'telep'
  CHECK (location_code IN ('telep', 'podbara'));

ALTER TABLE calculation_tokens ADD COLUMN menu_location_code text NOT NULL DEFAULT 'telep'
  CHECK (menu_location_code IN ('telep', 'podbara'));

ALTER TABLE orders ADD COLUMN menu_location_code text NOT NULL DEFAULT 'telep'
  CHECK (menu_location_code IN ('telep', 'podbara'));

UPDATE orders SET menu_location_code = 'podbara' WHERE pickup_location_code = 'podbara';
