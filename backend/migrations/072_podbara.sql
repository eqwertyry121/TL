-- Historical receipts, kitchen grants and reservation snapshots are immutable.
ALTER TABLE reservation_locations ADD COLUMN retired boolean NOT NULL DEFAULT false;
UPDATE reservation_locations SET retired=true WHERE code='telep';
ALTER TABLE categories ALTER COLUMN location_code SET DEFAULT 'podbara';
ALTER TABLE calculation_tokens ALTER COLUMN menu_location_code SET DEFAULT 'podbara';
ALTER TABLE orders ALTER COLUMN menu_location_code SET DEFAULT 'podbara';
ALTER TABLE restaurant_schedule ALTER COLUMN location_code SET DEFAULT 'podbara';
ALTER TABLE reservations ALTER COLUMN location_code SET DEFAULT 'podbara';
ALTER TABLE staff ALTER COLUMN kitchen_locations SET DEFAULT ARRAY['podbara']::text[];

-- A blank installation has only the original seed menu. Never change a populated restaurant.
UPDATE categories SET location_code='podbara'
WHERE location_code='telep' AND NOT EXISTS (SELECT FROM categories WHERE location_code='podbara')
  AND NOT EXISTS (SELECT FROM orders) AND NOT EXISTS (SELECT FROM reservations)
  AND NOT EXISTS (SELECT FROM users WHERE telegram_user_id<>8241921060);
