package store

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// DeliveryLocationSettings holds the delivery settings for one restaurant.
type DeliveryLocationSettings struct {
	currency        string
	maxItemQuantity int
	PreserveEnabled bool   `json:"preserve_enabled,omitempty"`
	DispatchAddress string `json:"dispatch_address"`
	inheritsCutoff  bool
	manuallyClosed  bool
	timingEnabled   bool
	Location        string `json:"location"`
	Enabled         bool   `json:"enabled"`
	FeeMinor        int    `json:"fee_minor"`
	FreeFromMinor   int    `json:"free_from_minor"`
	MinimumMinor    int    `json:"minimum_minor"`
	PrepMinutes     int    `json:"prep_minutes"`
	OpenTime        string `json:"open_time"`
	CutoffTime      string `json:"cutoff_time"`
}

func loadDeliveryLocation(ctx context.Context, q staffQueryer, location string, lock bool) (DeliveryLocationSettings, error) {
	settings := DeliveryLocationSettings{Location: location}
	query := `SELECT COALESCE(l.enabled,a.delivery_enabled), COALESCE(l.fee_minor,a.flat_delivery_fee_minor),
		l.free_from_minor, COALESCE(l.minimum_minor,a.delivery_minimum_order_minor), COALESCE(l.prep_minutes,a.delivery_min_lead_minutes),
		to_char(l.open_time,'HH24:MI'), to_char(l.cutoff_time,'HH24:MI'), r.address, l.location_code='telep' AND l.prep_minutes IS NULL,
		r.manually_closed,a.currency,a.max_item_quantity,a.delivery_timing_enabled
		FROM reservation_locations r JOIN location_delivery_settings l ON r.code=l.location_code CROSS JOIN app_settings a WHERE l.location_code=$1 AND a.id=true AND NOT r.retired`
	if lock {
		query += " FOR SHARE OF r,l,a"
	}
	err := q.QueryRow(ctx, query, location).Scan(&settings.Enabled, &settings.FeeMinor,
		&settings.FreeFromMinor, &settings.MinimumMinor, &settings.PrepMinutes, &settings.OpenTime, &settings.CutoffTime, &settings.DispatchAddress, &settings.inheritsCutoff, &settings.manuallyClosed, &settings.currency, &settings.maxItemQuantity, &settings.timingEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return settings, core.ErrRestaurantClosed
	}
	return settings, err
}

// DeliveryLocation reads the effective settings, including inherited legacy values.
func (s *Store) DeliveryLocation(ctx context.Context, location string) (DeliveryLocationSettings, error) {
	location, err := core.MenuLocation(location)
	if err != nil {
		return DeliveryLocationSettings{}, err
	}
	return loadDeliveryLocation(ctx, s.pool, location, false)
}

func (s *Store) SetLocationDeliveryEnabled(ctx context.Context, sess core.Session, location string, enabled bool) error {
	if sess.ActiveRole != core.RoleAdmin {
		return core.ErrForbidden
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer rollback(ctx, tx)
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "delivery-settings:"+location); err != nil {
		return err
	}
	before, err := loadDeliveryLocation(ctx, tx, location, true)
	if err != nil {
		return err
	}
	if enabled && location != core.DeliveryLocation {
		return core.ErrDeliveryUnavailable
	}
	if before.Enabled == enabled {
		return tx.Commit(ctx)
	}
	if _, err := tx.Exec(ctx, `UPDATE location_delivery_settings SET enabled=$2 WHERE location_code=$1`, location, enabled); err != nil {
		return err
	}
	if err := bumpRuntimeRevisionTx(ctx, tx); err != nil {
		return err
	}
	if err := s.insertAuditTx(ctx, tx, sess, "location.delivery_enabled", "restaurant_location", nil, location,
		map[string]any{"enabled": before.Enabled}, map[string]any{"enabled": enabled}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// UpdateDeliveryLocation writes settings for a single restaurant and records the change.
func (s *Store) UpdateDeliveryLocation(ctx context.Context, sess core.Session, input DeliveryLocationSettings) (DeliveryLocationSettings, error) {
	if sess.ActiveRole != core.RoleAdmin {
		return DeliveryLocationSettings{}, core.ErrForbidden
	}
	location, err := core.MenuLocation(input.Location)
	_, openErr := time.Parse("15:04", input.OpenTime)
	_, cutoffErr := time.Parse("15:04", input.CutoffTime)
	input.DispatchAddress = strings.TrimSpace(input.DispatchAddress)
	if location != core.DeliveryLocation || len([]rune(input.DispatchAddress)) > 240 || input.FreeFromMinor < 0 || input.FreeFromMinor > 10000000 || input.MinimumMinor != 0 || err != nil || openErr != nil || cutoffErr != nil || len(input.OpenTime) != 5 || len(input.CutoffTime) != 5 || input.OpenTime >= input.CutoffTime ||
		input.FeeMinor < 0 || input.MinimumMinor < 0 || input.FeeMinor > 10000000 || input.MinimumMinor > 10000000 ||
		input.PrepMinutes < 5 || input.PrepMinutes > 180 {
		return DeliveryLocationSettings{}, core.ErrInvalidInput
	}
	input.Location = location
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return DeliveryLocationSettings{}, err
	}
	defer rollback(ctx, tx)
	// Serialize edits to each location without relying on a browser-side lock.
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "delivery-settings:"+location); err != nil {
		return DeliveryLocationSettings{}, err
	}
	before, err := loadDeliveryLocation(ctx, tx, location, true)
	if err != nil {
		return DeliveryLocationSettings{}, err
	}
	if input.PreserveEnabled {
		input.Enabled = before.Enabled
		input.PreserveEnabled = false
	}
	if _, err := tx.Exec(ctx, `UPDATE location_delivery_settings SET enabled=$2, fee_minor=$3,
		minimum_minor=$4, free_from_minor=$8, prep_minutes=$5, open_time=$6::time, cutoff_time=$7::time WHERE location_code=$1`,
		location, input.Enabled, input.FeeMinor, input.MinimumMinor, input.PrepMinutes, input.OpenTime, input.CutoffTime, input.FreeFromMinor); err != nil {
		return DeliveryLocationSettings{}, err
	}
	if _, err = tx.Exec(ctx, `UPDATE reservation_locations SET address=$2,version=version+1,updated_at=now() WHERE code=$1`, location, input.DispatchAddress); err != nil {
		return DeliveryLocationSettings{}, err
	}
	if err := bumpRuntimeRevisionTx(ctx, tx); err != nil {
		return DeliveryLocationSettings{}, err
	}
	if err := s.insertAuditTx(ctx, tx, sess, "delivery.settings", "restaurant_location", nil, location,
		map[string]any{"settings": withoutDispatch(before)}, map[string]any{"settings": withoutDispatch(input)}); err != nil {
		return DeliveryLocationSettings{}, err
	}
	return input, tx.Commit(ctx)
}

func applyDeliveryLocation(settings core.Settings, delivery DeliveryLocationSettings) core.Settings {
	settings.DeliveryEnabled = delivery.Enabled
	settings.DeliveryTimingEnabled = delivery.timingEnabled
	settings.FlatDeliveryFeeMinor = delivery.FeeMinor
	settings.DeliveryMinimumOrderMinor = delivery.MinimumMinor
	settings.DeliveryFreeFromMinor = delivery.FreeFromMinor
	settings.LocationDayOff = delivery.manuallyClosed
	settings.DeliveryMinLeadMinutes = delivery.PrepMinutes
	if !delivery.inheritsCutoff {
		settings.DeliveryLastTargetTime = delivery.CutoffTime
	}
	settings.Schedule = append([]core.ScheduleDay(nil), settings.Schedule...)
	for i, day := range settings.Schedule {
		open := max(day.OpenTime, delivery.OpenTime)
		cutoff := min(day.OrderCutoffTime, delivery.CutoffTime)
		if open >= cutoff {
			settings.Schedule[i].Closed = true
			continue
		}
		settings.Schedule[i].OpenTime = open
		settings.Schedule[i].OrderCutoffTime = cutoff
	}
	return settings
}

// KitchenLocations returns the active assignments for the kitchen session.
func (s *Store) KitchenLocations(ctx context.Context, sess core.Session) ([]string, error) {
	if sess.ActiveRole != core.RoleKitchen {
		return nil, core.ErrForbidden
	}
	var locations []string
	err := s.pool.QueryRow(ctx, `SELECT kitchen_locations FROM staff
		WHERE telegram_user_id=$1 AND role='KITCHEN' AND active`, sess.TelegramUserID).Scan(&locations)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, core.ErrForbidden
	}
	return locations, err
}

func requireKitchenOrder(ctx context.Context, q staffQueryer, sess core.Session, orderID uuid.UUID) error {
	var assigned string
	err := q.QueryRow(ctx, `SELECT o.menu_location_code FROM orders o JOIN staff s
		ON o.menu_location_code=ANY(s.kitchen_locations) WHERE o.id=$1
		AND s.telegram_user_id=$2 AND s.role='KITCHEN' AND s.active FOR SHARE OF s`, orderID, sess.TelegramUserID).Scan(&assigned)
	if errors.Is(err, pgx.ErrNoRows) {
		return core.ErrForbidden
	}
	return err
}

// FulfillmentHealth summarizes active overdue orders and late marks by location and kind.
func (s *Store) FulfillmentHealth(ctx context.Context, sess core.Session, now time.Time) ([]map[string]any, error) {
	if sess.ActiveRole != core.RoleAdmin {
		return nil, core.ErrForbidden
	}
	rows, err := s.pool.Query(ctx, `SELECT o.menu_location_code, o.fulfillment_type,
		COUNT(*) FILTER (WHERE o.fulfillment_status='NEW' AND o.pickup_at <= $1)::int,
		COUNT(*) FILTER (WHERE o.fulfillment_status='READY_FOR_PICKUP' AND o.pickup_at <= $1)::int,
		COUNT(*) FILTER (WHERE o.ready_at > o.pickup_at AND o.created_at >= $2)::int,
		COUNT(*) FILTER (WHERE o.delivered_at > o.pickup_at + interval '30 minutes' AND o.created_at >= $2)::int,
		COUNT(*) FILTER (WHERE o.fulfillment_status='CANCELLED' AND o.created_at >= $2)::int
		FROM orders o WHERE o.created_at >= $2
		OR o.fulfillment_status IN ('NEW','READY_FOR_PICKUP')
		GROUP BY 1,2 ORDER BY 1,2`, now.Add(-30*time.Minute), now.AddDate(0, 0, -30))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []map[string]any{}
	for rows.Next() {
		var location, kind string
		var waitingReady, waitingPickup, lateReady, latePickup, cancelled int
		if err := rows.Scan(&location, &kind, &waitingReady, &waitingPickup, &lateReady, &latePickup, &cancelled); err != nil {
			return nil, err
		}
		result = append(result, map[string]any{
			"location": location, "fulfillment_type": kind,
			"waiting_ready": waitingReady, "waiting_pickup": waitingPickup,
			"late_ready": lateReady, "late_pickup": latePickup, "cancelled": cancelled,
		})
	}
	return result, rows.Err()
}

func withoutDispatch(s DeliveryLocationSettings) DeliveryLocationSettings {
	s.DispatchAddress = ""
	return s
}

func validateKitchenLocations(locations []string) bool {
	if len(locations) < 1 || len(locations) > 3 {
		return false
	}
	seen := map[string]bool{}
	for _, code := range locations {
		if (code != "telep" && code != core.CurrentLocation && code != core.DeliveryLocation) || seen[code] {
			return false
		}
		seen[code] = true
	}
	return true
}

func (s *Store) DeliveryOrderSettings(ctx context.Context, location string) (core.Settings, error) {
	settings, err := s.SettingsForLocationWithClosure(ctx, location)
	if err != nil {
		return settings, err
	}
	return s.ApplyLocationDeliverySettings(ctx, location, settings)
}

func (s *Store) ApplyLocationDeliverySettings(ctx context.Context, location string, settings core.Settings) (core.Settings, error) {
	delivery, err := loadDeliveryLocation(ctx, s.pool, location, false)
	if err != nil {
		return settings, err
	}
	return applyDeliveryLocation(settings, delivery), nil
}

func pickupCookTime(settings core.Settings, pickupAt, cookAt time.Time) time.Time {
	if cookAt.IsZero() {
		return pickupAt.Add(-time.Duration(settings.PickupMinLeadMinutes) * time.Minute)
	}
	return cookAt
}
