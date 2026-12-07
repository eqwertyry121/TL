ALTER TABLE reservation_locations ADD COLUMN manually_closed boolean NOT NULL DEFAULT false;

-- Preserve active closures without turning old, expired days off into closures.
UPDATE reservation_locations SET manually_closed=true
WHERE closed_on=(now() AT TIME ZONE 'Europe/Belgrade')::date;
