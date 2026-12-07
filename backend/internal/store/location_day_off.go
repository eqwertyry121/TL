package store

import (
	"context"
	"time"
	_ "time/tzdata"

	"github.com/eqwertyry121/TL/backend/internal/core"
)

func belgradeDate(now time.Time) string {
	loc, _ := time.LoadLocation(reservationTimezone)
	return now.In(loc).Format(time.DateOnly)
}

func locationClosedOn(ctx context.Context, q staffQueryer, location, date string) (bool, error) {
	var closed bool
	err := q.QueryRow(ctx, `SELECT COALESCE(closed_on=$2::text::date, false) FROM reservation_locations WHERE code=$1`, location, date).Scan(&closed)
	return closed, err
}

func (s *Store) LocationClosedToday(ctx context.Context, location string, now time.Time) (bool, error) {
	return locationClosedOn(ctx, s.pool, location, belgradeDate(now))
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
	if err := tx.QueryRow(ctx, `SELECT COALESCE(closed_on=$2::text::date, false)
		FROM reservation_locations WHERE code=$1 FOR UPDATE`, location, date).Scan(&before); err != nil {
		return err
	}
	if before == closed {
		return tx.Commit(ctx)
	}
	if _, err := tx.Exec(ctx, `UPDATE reservation_locations SET closed_on=CASE WHEN $2 THEN $3::text::date END WHERE code=$1`, location, closed, date); err != nil {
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

func (s *Store) SettingsForLocationAt(ctx context.Context, location string, now time.Time) (core.Settings, error) {
	settings, err := s.SettingsForLocation(ctx, location)
	if err != nil {
		return settings, err
	}
	settings.LocationDayOff, err = s.LocationClosedToday(ctx, location, now)
	return settings, err
}
