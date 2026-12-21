-- A kitchen with no public address, dining room or pickup service.
ALTER TABLE categories DROP CONSTRAINT IF EXISTS categories_location_code_check,
  ADD CONSTRAINT categories_location_code_check CHECK (location_code IN ('telep','podbara','delivery'));
ALTER TABLE calculation_tokens DROP CONSTRAINT IF EXISTS calculation_tokens_menu_location_code_check,
  ADD CONSTRAINT calculation_tokens_menu_location_code_check CHECK (menu_location_code IN ('telep','podbara','delivery'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_free_from_minor integer NOT NULL DEFAULT 0 CHECK (delivery_free_from_minor >= 0);
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_menu_location_code_check,
  ADD CONSTRAINT orders_menu_location_code_check CHECK (menu_location_code IN ('telep','podbara','delivery'));
ALTER TABLE location_delivery_settings DROP CONSTRAINT IF EXISTS location_delivery_settings_location_code_check,
  ADD CONSTRAINT location_delivery_settings_location_code_check CHECK (location_code IN ('telep','podbara','delivery')),
  ADD COLUMN IF NOT EXISTS free_from_minor integer NOT NULL DEFAULT 0 CHECK (free_from_minor >= 0);
ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_kitchen_locations_check,
  ADD CONSTRAINT staff_kitchen_locations_check CHECK (cardinality(kitchen_locations) BETWEEN 1 AND 3
    AND kitchen_locations <@ ARRAY['telep','podbara','delivery']);

INSERT INTO reservation_locations (code,name,address,max_guests,booking_mode,is_open,pickup_open)
VALUES ('delivery','Dostava','',1,'seats',false,false) ON CONFLICT DO NOTHING;
INSERT INTO restaurant_schedule(location_code,day_of_week,closed,open_time,order_cutoff_time,close_time)
SELECT 'delivery',day_of_week,closed,open_time,order_cutoff_time,close_time
FROM restaurant_schedule WHERE location_code='podbara' ON CONFLICT DO NOTHING;

UPDATE location_delivery_settings SET enabled=false WHERE location_code='podbara';
INSERT INTO location_delivery_settings(location_code,enabled,fee_minor,minimum_minor,free_from_minor,prep_minutes)
VALUES ('delivery',false,500,0,3000,30) ON CONFLICT DO NOTHING;

-- Build the category mapping in the same statement as the snapshot.
-- Both menus may reference the same immutable media, never the same item ID.
WITH source AS MATERIALIZED (
  SELECT id AS old_id, gen_random_uuid() AS new_id, title_ru,title_sr,title_en,sort_order,visible
  FROM categories WHERE location_code='podbara' AND NOT archived
    AND NOT EXISTS (SELECT FROM categories WHERE location_code='delivery')
), copies AS (
  INSERT INTO categories (id,location_code,title_ru,title_sr,title_en,sort_order,visible)
  SELECT new_id,'delivery',title_ru,title_sr,title_en,sort_order,visible FROM source RETURNING id
)
INSERT INTO menu_items (category_id,title_ru,title_sr,title_en,description_ru,description_sr,description_en,
  price_minor,currency,photo_path,weight_text,min_quantity,allergen_text_ru,allergen_text_sr,allergen_text_en,
  sort_order,visible,discount_percent)
SELECT copies.id,m.title_ru,m.title_sr,m.title_en,m.description_ru,m.description_sr,m.description_en,
  m.price_minor,m.currency,m.photo_path,m.weight_text,m.min_quantity,m.allergen_text_ru,m.allergen_text_sr,
  m.allergen_text_en,m.sort_order,m.visible,m.discount_percent
FROM source JOIN copies ON copies.id=source.new_id JOIN menu_items m ON m.category_id=source.old_id
WHERE NOT m.archived;
