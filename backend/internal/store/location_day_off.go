package store

import (
	"context"
	"net/url"
	"time"
	_ "time/tzdata"

	"github.com/eqwertyry121/TL/backend/internal/core"
)

func belgradeDate(now time.Time) string {
	loc, _ := time.LoadLocation(reservationTimezone)
	return now.In(loc).Format(time.DateOnly)
}

func locationManuallyClosed(ctx context.Context, q staffQueryer, location string) (bool, error) {
	var closed bool
	err := q.QueryRow(ctx, `SELECT manually_closed OR retired FROM reservation_locations WHERE code=$1`, location).Scan(&closed)
	return closed, err
}

func (s *Store) LocationSwitches(ctx context.Context, location string) (closed, terminal bool, err error) {
	err = s.pool.QueryRow(ctx, `SELECT manually_closed OR retired, terminal_enabled AND NOT retired
		FROM reservation_locations WHERE code=$1`, location).Scan(&closed, &terminal)
	return
}

func (s *Store) SetTerminalEnabled(ctx context.Context, sess core.Session, location string, enabled bool) error {
	if sess.ActiveRole != core.RoleAdmin {
		return core.ErrForbidden
	}
	if location != core.CurrentLocation && location != core.DeliveryLocation {
		return core.ErrInvalidInput
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer rollback(ctx, tx)
	var before bool
	if err := tx.QueryRow(ctx, `SELECT terminal_enabled FROM reservation_locations
		WHERE code=$1 AND NOT retired FOR UPDATE`, location).Scan(&before); err != nil {
		return err
	}
	if before == enabled {
		return tx.Commit(ctx)
	}
	if _, err := tx.Exec(ctx, `UPDATE reservation_locations SET terminal_enabled=$2 WHERE code=$1`, location, enabled); err != nil {
		return err
	}
	if err := bumpRuntimeRevisionTx(ctx, tx); err != nil {
		return err
	}
	if err := s.insertAuditTx(ctx, tx, sess, "location.terminal", "restaurant_location", nil, location,
		map[string]any{"terminal_enabled": before}, map[string]any{"terminal_enabled": enabled}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) SetLocationDayOff(ctx context.Context, sess core.Session, location string, closed bool, now time.Time) error {
	if sess.ActiveRole != core.RoleAdmin {
		return core.ErrForbidden
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer rollback(ctx, tx)
	date := belgradeDate(now)
	var before bool
	if err := tx.QueryRow(ctx, `SELECT manually_closed
		FROM reservation_locations WHERE code=$1 AND NOT retired FOR UPDATE`, location).Scan(&before); err != nil {
		return err
	}
	if before == closed {
		return tx.Commit(ctx)
	}
	if _, err := tx.Exec(ctx, `UPDATE reservation_locations
		SET manually_closed=$2, closed_on=CASE WHEN $2 THEN $3::text::date END WHERE code=$1`, location, closed, date); err != nil {
		return err
	}
	if err := bumpRuntimeRevisionTx(ctx, tx); err != nil {
		return err
	}
	if err := s.insertAuditTx(ctx, tx, sess, "location.day_off", "restaurant_location", nil, location,
		map[string]any{"date": date, "closed": before}, map[string]any{"date": date, "closed": closed}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) SettingsForLocationWithClosure(ctx context.Context, location string) (core.Settings, error) {
	settings, err := s.SettingsForLocation(ctx, location)
	if err != nil {
		return settings, err
	}
	var pickupOpen bool
	err = s.pool.QueryRow(ctx, `SELECT manually_closed OR retired, terminal_enabled AND NOT retired, pickup_open, address,
		COALESCE((SELECT enabled FROM location_delivery_settings WHERE location_code=$1),$2)
		FROM reservation_locations WHERE code=$1`, location, settings.DeliveryEnabled).Scan(&settings.LocationDayOff, &settings.TerminalEnabled, &pickupOpen, &settings.PickupAddress, &settings.DeliveryEnabled)
	settings.PickupEnabled = settings.PickupEnabled && pickupOpen
	settings.PickupMapURL = mapURL(settings.PickupAddress)
	if location == core.DeliveryLocation {
		settings.PickupEnabled = false
		settings.PickupAddress, settings.PickupMapURL = "", ""
	}
	return settings, err
}

func mapURL(address string) string {
	return "https://www.google.com/maps/search/?api=1&query=" + url.QueryEscape(address+", Novi Sad")
}
