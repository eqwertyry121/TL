package store_test

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/eqwertyry121/TL/backend/internal/db"
	"github.com/eqwertyry121/TL/backend/internal/store"
)

func TestReservationLocationMigrationPreservesExistingBookings(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	seedLegacyLocations(t, ctx, pool)
	now := time.Date(2026, 8, 18, 8, 0, 0, 0, time.UTC)
	client := clientSession(t, ctx, st, clientTelegramID+1999)
	booking, err := st.CreateReservation(ctx, client, store.CreateReservationInput{LocationCode: "telep", Date: "2026-08-19", StartHour: 18, Guests: 2}, "legacy-booking", now)
	if err != nil {
		t.Fatal(err)
	}
	// Restore the pre-063 schema while retaining a real legacy reservation.
	_, err = pool.Exec(ctx, `
		DELETE FROM restaurant_schedule WHERE location_code IN ('podbara','delivery');
		ALTER TABLE restaurant_schedule DROP CONSTRAINT restaurant_schedule_pkey,
			DROP COLUMN location_code, ADD PRIMARY KEY (day_of_week);
		DROP TABLE reservation_location_schedule;
		ALTER TABLE reservations DROP CONSTRAINT reservations_owner_check,
			DROP CONSTRAINT reservations_minute_check,
			DROP COLUMN created_by_admin_user_id, DROP COLUMN start_minute, DROP COLUMN end_minute,
			DROP COLUMN location_name_snapshot, DROP COLUMN location_address_snapshot, DROP COLUMN table_label_snapshot,
			ALTER COLUMN client_user_id SET NOT NULL;
		ALTER TABLE reservations DROP CONSTRAINT reservations_location_table_check,
			DROP COLUMN location_code, ALTER COLUMN table_id SET NOT NULL,
			DROP CONSTRAINT reservations_guests_check,
			ADD CONSTRAINT reservations_guests_check CHECK (guests BETWEEN 1 AND 20);
		DROP TABLE reservation_locations;
		DELETE FROM schema_migrations WHERE version IN ('063_reservation_locations.sql', '064_reservation_management.sql', '066_pickup_location_open.sql', '068_location_business_schedule.sql', '070_location_day_off.sql', '071_persistent_location_closure.sql','072_podbara.sql','073_delivery_kitchen.sql');
	`)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("migrate existing booking: %v", err)
	}
	after, err := st.ActiveReservation(ctx, client, now)
	if err != nil || after == nil || after.ID != booking.ID || after.LocationCode != "telep" || after.TableID == nil || *after.TableID != *booking.TableID {
		t.Fatalf("legacy booking changed during migration: before=%+v after=%+v err=%v", booking, after, err)
	}
}

func TestLocationClosurePersistsUntilReopened(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	seedLegacyLocations(t, ctx, pool)
	admin := bootstrapOwnerSession(t, ctx, st)
	client := clientSession(t, ctx, st, clientTelegramID+2203)
	now := time.Date(2026, 8, 18, 10, 0, 0, 0, time.UTC)
	if _, err := pool.Exec(ctx, "UPDATE app_settings SET delivery_timing_enabled=true"); err != nil {
		t.Fatal(err)
	}
	if err := st.SetLocationDayOff(ctx, client, "podbara", true, now); !errors.Is(err, core.ErrForbidden) {
		t.Fatalf("client can close a location: %v", err)
	}
	if err := st.SetLocationDeliveryEnabled(ctx, admin, "delivery", true); err != nil {
		t.Fatal(err)
	}
	if err := st.SetLocationDayOff(ctx, admin, "podbara", true, now); err != nil {
		t.Fatal(err)
	}
	pickup, err := st.PickupSlotsForLocation(ctx, client, now, "podbara")
	if err != nil || len(pickup.Slots) != 0 {
		t.Fatalf("closed location has pickup slots: %+v, %v", pickup, err)
	}
	delivery, err := st.DeliverySlotsForLocation(ctx, client, now, "delivery")
	if err != nil || delivery.ASAP == nil {
		t.Fatalf("closing Podbara stopped independent delivery: %+v, %v", delivery, err)
	}
	telep, err := st.PickupSlotsForLocation(ctx, client, now, "telep")
	if err != nil || len(telep.Slots) == 0 {
		t.Fatalf("other location lost pickup slots: %+v, %v", telep, err)
	}
	booking, err := st.ReservationAvailability(ctx, client, "podbara", 2, now)
	if err != nil || len(booking.Days) < 2 || slices.ContainsFunc(booking.Days, func(day core.ReservationAvailabilityDay) bool {
		return len(day.Minutes) > 0
	}) {
		t.Fatalf("closed location still has reservation slots: %+v, %v", booking, err)
	}
	if _, err := st.CreateReservation(ctx, client, store.CreateReservationInput{
		LocationCode: "podbara", Date: "2026-08-19", StartHour: 18, Guests: 2,
	}, "closed-podbara", now); !errors.Is(err, core.ErrReservationLocationClosed) {
		t.Fatalf("stale booking request wasn't blocked: %v", err)
	}
	tomorrow := now.AddDate(0, 0, 1)
	settings, err := st.SettingsForLocationWithClosure(ctx, "podbara")
	if err != nil {
		t.Fatal(err)
	}
	if result := core.CanAcceptOrder(tomorrow, settings); result.OK || result.Reason != "location_day_off" || !result.NextOpening.IsZero() {
		t.Fatalf("closure expired or advertised a reopening time: %+v", result)
	}
	if err := st.SetLocationDayOff(ctx, admin, "podbara", false, tomorrow); err != nil {
		t.Fatal(err)
	}
	delivery, err = st.DeliverySlotsForLocation(ctx, client, tomorrow, "delivery")
	if err != nil || delivery.ASAP == nil {
		t.Fatalf("reopening changed the delivery preference: %+v, %v", delivery, err)
	}
}

func TestReservationLocationsCapacityAndClose(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	seedLegacyLocations(t, ctx, pool)
	admin := bootstrapOwnerSession(t, ctx, st)
	first := clientSession(t, ctx, st, clientTelegramID+2001)
	second := clientSession(t, ctx, st, clientTelegramID+2002)
	third := clientSession(t, ctx, st, clientTelegramID+2003)
	now := time.Date(2026, 8, 18, 8, 0, 0, 0, time.UTC)
	input := store.CreateReservationInput{LocationCode: "podbara", Date: "2026-08-19", StartHour: 18, Guests: 11, Locale: "ru"}

	booking, err := st.CreateReservation(ctx, first, input, "podbara-one", now)
	if err != nil || booking.TableID != nil || booking.TableLabel != "" || booking.LocationAddress != "Temerinska 44" {
		t.Fatalf("seat reservation = %+v, err=%v", booking, err)
	}
	input.Guests = 10
	secondBooking, err := st.CreateReservation(ctx, second, input, "podbara-two", now)
	if err != nil {
		t.Fatalf("fill remaining ten seats: %v", err)
	}
	availability, err := st.ReservationAvailability(ctx, third, "podbara", 1, now)
	if err != nil || slices.Contains(availability.Days[1].Hours, 18) || slices.Contains(availability.Days[1].Hours, 19) {
		t.Fatalf("full capacity availability = %+v, err=%v", availability, err)
	}
	input.Guests = 1
	if _, err := st.CreateReservation(ctx, third, input, "podbara-overflow", now); !errors.Is(err, core.ErrReservationUnavailable) {
		t.Fatalf("overflow error = %v", err)
	}
	if _, err := st.CancelReservation(ctx, third, booking.ID, false); !errors.Is(err, core.ErrForbidden) {
		t.Fatalf("foreign cancellation error = %v", err)
	}
	if other, err := st.ActiveReservation(ctx, third, now); err != nil || other != nil {
		t.Fatalf("another client's reservation was exposed: %+v, %v", other, err)
	}
	if _, err := st.SetReservationLocationOpen(ctx, third, "podbara", false); !errors.Is(err, core.ErrForbidden) {
		t.Fatalf("client closing location error = %v", err)
	}
	if _, err := st.SetReservationLocationOpen(ctx, admin, "podbara", false); err != nil {
		t.Fatalf("close location: %v", err)
	}
	availability, err = st.ReservationAvailability(ctx, third, "podbara", 1, now)
	if err != nil || len(availability.Days[1].Hours) != 0 {
		t.Fatalf("closed location availability = %+v, err=%v", availability, err)
	}
	if _, err := st.CreateReservation(ctx, third, input, "podbara-closed", now); !errors.Is(err, core.ErrReservationLocationClosed) {
		t.Fatalf("closed location accepted booking: %v", err)
	}
	active, err := st.ActiveReservation(ctx, first, now)
	if err != nil || active == nil || active.ID != booking.ID {
		t.Fatalf("closing altered existing reservation: %+v, %v", active, err)
	}
	telep, err := st.ReservationAvailability(ctx, third, "telep", 2, now)
	if err != nil || !slices.Contains(telep.Days[1].Hours, 18) {
		t.Fatalf("other location affected: %+v, %v", telep, err)
	}
	if _, err := st.SetReservationLocationOpen(ctx, admin, "podbara", true); err != nil {
		t.Fatalf("reopen location: %v", err)
	}
	if _, err := st.CancelReservation(ctx, second, secondBooking.ID, false); err != nil {
		t.Fatalf("cancel and release seats: %v", err)
	}
	input.Guests = 10
	if _, err := st.CreateReservation(ctx, third, input, "podbara-after-cancel", now); err != nil {
		t.Fatalf("reuse released seats: %v", err)
	}
	if _, err := st.ReservationAvailability(ctx, third, "podbara", 22, now); !errors.Is(err, core.ErrInvalidInput) {
		t.Fatalf("22 guests allowed: %v", err)
	}
	fourth := clientSession(t, ctx, st, clientTelegramID+2004)
	fullParty := store.CreateReservationInput{LocationCode: "podbara", Date: "2026-08-20", StartHour: 18, Guests: 21}
	if _, err := st.CreateReservation(ctx, fourth, fullParty, "podbara-all-seats", now); err != nil {
		t.Fatalf("single booking for 21 guests: %v", err)
	}
	locations, err := st.ReservationLocations(ctx, admin)
	if err != nil || len(locations) != 2 || !locations[1].IsOpen {
		t.Fatalf("reopened location did not persist: %+v, %v", locations, err)
	}
	var auditCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE action='reservation_location.update'`).Scan(&auditCount); err != nil || auditCount != 2 {
		t.Fatalf("location audit count = %d, err=%v", auditCount, err)
	}
	input.LocationCode = "telep"
	input.Guests = 11
	if _, err := st.CreateReservation(ctx, first, input, "podbara-one", now); !errors.Is(err, core.ErrIdempotencyConflict) {
		t.Fatalf("idempotency key did not include location: %v", err)
	}
}

func TestReservationSeatsCheckEachOverlappingHour(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	now := time.Date(2026, 8, 18, 8, 0, 0, 0, time.UTC)
	for i, hour := range []int{13, 15} {
		client := clientSession(t, ctx, st, clientTelegramID+2100+int64(i))
		_, err := st.CreateReservation(ctx, client, store.CreateReservationInput{LocationCode: "podbara", Date: "2026-08-19", StartHour: hour, Guests: 11}, fmt.Sprintf("staggered-%d", hour), now)
		if err != nil {
			t.Fatal(err)
		}
	}
	client := clientSession(t, ctx, st, clientTelegramID+2102)
	availability, err := st.ReservationAvailability(ctx, client, "podbara", 10, now)
	if err != nil || !slices.Contains(availability.Days[1].Hours, 14) {
		t.Fatalf("disjoint parties incorrectly summed: %+v, %v", availability, err)
	}
	_, err = st.CreateReservation(ctx, client, store.CreateReservationInput{LocationCode: "podbara", Date: "2026-08-19", StartHour: 14, Guests: 10}, "staggered-middle", now)
	if err != nil {
		t.Fatalf("reserve ten remaining seats in both hours: %v", err)
	}
}

func TestReservationSeatsConcurrentRequestsDoNotOverbook(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	now := time.Date(2026, 8, 18, 8, 0, 0, 0, time.UTC)
	clients := []core.Session{
		clientSession(t, ctx, st, clientTelegramID+2200),
		clientSession(t, ctx, st, clientTelegramID+2201),
	}
	start := make(chan struct{})
	errs := make(chan error, len(clients))
	var wg sync.WaitGroup
	for i, client := range clients {
		wg.Add(1)
		go func(i int, client core.Session) {
			defer wg.Done()
			<-start
			_, err := st.CreateReservation(ctx, client, store.CreateReservationInput{LocationCode: "podbara", Date: "2026-08-19", StartHour: 18, Guests: 12}, fmt.Sprintf("concurrent-%d", i), now)
			errs <- err
		}(i, client)
	}
	close(start)
	wg.Wait()
	close(errs)
	successes, unavailable := 0, 0
	for err := range errs {
		if err == nil {
			successes++
		} else if errors.Is(err, core.ErrReservationUnavailable) {
			unavailable++
		} else {
			t.Fatalf("concurrent request: %v", err)
		}
	}
	if successes != 1 || unavailable != 1 {
		t.Fatalf("concurrent outcomes: successes=%d unavailable=%d", successes, unavailable)
	}
}

func TestPodbaraOnlyKeepsRetiredOrdersFulfillable(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	client := clientSession(t, ctx, st, clientTelegramID+7801)
	admin := bootstrapOwnerSession(t, ctx, st)
	now := time.Date(2026, 8, 18, 10, 0, 0, 0, time.UTC)
	locations, err := st.ReservationLocations(ctx, client)
	if err != nil || len(locations) != 1 || locations[0].Code != "podbara" || locations[0].Address != "Temerinska 44" || locations[0].SeatCapacity != 21 {
		t.Fatalf("unexpected operational restaurant: %+v %v", locations, err)
	}
	settings, err := st.SettingsForLocationWithClosure(ctx, core.CurrentLocation)
	if err != nil || settings.PickupAddress != "Temerinska 44" || settings.PickupMapURL != "https://www.google.com/maps/search/?api=1&query=Temerinska+44%2C+Novi+Sad" {
		t.Fatalf("inconsistent pickup: %s %s %v", settings.PickupAddress, settings.PickupMapURL, err)
	}
	if _, err := st.CreateReservation(ctx, client, store.CreateReservationInput{LocationCode: "telep", Date: "2026-08-19", StartHour: 18, Guests: 2}, "retired-client", now); !errors.Is(err, core.ErrInvalidInput) {
		t.Fatalf("retired reservation: %v", err)
	}
	if _, err := st.AdminCreateReservation(ctx, admin, store.AdminReservationInput{LocationCode: "telep", Date: "2026-08-19", StartMinute: 1080, Duration: 120, GuestName: "Test", Guests: 2}, "retired-staff", now); !errors.Is(err, core.ErrInvalidInput) {
		t.Fatalf("retired manual reservation: %v", err)
	}
	if err := st.SetLocationDeliveryEnabled(ctx, admin, "podbara", false); err != nil {
		t.Fatal(err)
	}
	items := []core.CartItemInput{{ItemID: classicKhinkaliID, Quantity: 5}}
	if _, err := st.CalculateForMenu(ctx, client, items, core.FulfillmentDelivery, store.DeliveryTimingInput{}, now, ""); !errors.Is(err, core.ErrDeliveryUnavailable) {
		t.Fatalf("delivery disabled: %v", err)
	}
	if _, err := st.CalculateForMenu(ctx, client, items, core.FulfillmentPickup, store.DeliveryTimingInput{}, now, ""); err != nil {
		t.Fatalf("default menu: %v", err)
	}
	// An accepted order and a quote that was still open when Telep closed.
	seedLegacyLocations(t, ctx, pool)
	tomorrow := time.Now().UTC().AddDate(0, 0, 1)
	now = time.Date(tomorrow.Year(), tomorrow.Month(), tomorrow.Day(), 10, 0, 0, 0, time.UTC)
	if _, err = pool.Exec(ctx, `UPDATE app_settings SET cash_location_required=false,pickup_enabled=true;
 UPDATE staff SET kitchen_locations=ARRAY['telep'] WHERE role='KITCHEN'`); err != nil {
		t.Fatal(err)
	}
	kitchen := admin
	kitchen.ActiveRole = core.RoleKitchen
	slots, err := st.PickupSlotsForLocation(ctx, client, now, "telep")
	if err != nil || len(slots.Slots) == 0 {
		t.Fatalf("legacy slots: %v", err)
	}
	input := func(c core.Session) store.CreateOrderInput {
		quote, err := st.CalculateForMenu(ctx, c, items, core.FulfillmentPickup, store.DeliveryTimingInput{}, now, "telep")
		if err != nil {
			t.Fatal(err)
		}
		return store.CreateOrderInput{MenuLocationCode: "telep", PickupLocationCode: "telep", CalculationToken: quote.Token, PickupAt: &slots.Slots[0].PickupAt, FulfillmentType: core.FulfillmentPickup, PaymentMethod: core.PaymentCash, TermsAccepted: true, Locale: "ru"}
	}
	accepted, err := st.CreateCashOrder(ctx, client, input(client), "retired-accepted", "retired-accepted", now)
	if err != nil {
		t.Fatal(err)
	}
	other := clientSession(t, ctx, st, clientTelegramID+7802)
	pending := input(other)
	if _, err = pool.Exec(ctx, `UPDATE reservation_locations SET retired=true WHERE code='telep'`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateCashOrder(ctx, other, pending, "retired-pending", "retired-pending", now); err == nil {
		t.Fatal("stale quote created a new order")
	}
	if _, err := st.CalculateAddition(ctx, client, accepted.ID, items, now); err == nil {
		t.Fatal("retired order allowed an addition")
	}
	ready, err := st.MarkReady(ctx, kitchen, accepted.ID, "legacy-ready", "legacy-ready", accepted.Version)
	if err != nil {
		t.Fatal(err)
	}
	done, err := st.MarkPickupCollected(ctx, kitchen, ready.ID, "legacy-done", "legacy-done", ready.Version, false)
	if err != nil || done.FulfillmentStatus != core.StatusDelivered || done.MenuLocationCode != "telep" || done.TotalMinor != accepted.TotalMinor || done.PickupAddress != accepted.PickupAddress {
		t.Fatalf("legacy pickup history changed: %v", err)
	}
}

func TestPodbaraPickupSwitchRestoresLegacyGlobalPause(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	admin := bootstrapOwnerSession(t, ctx, st)
	if _, err := pool.Exec(ctx, `UPDATE app_settings SET pickup_enabled=false WHERE id=true`); err != nil {
		t.Fatal(err)
	}
	for _, enabled := range []bool{false, true, false, true} {
		locations, err := st.ReservationLocations(ctx, admin)
		if err != nil || len(locations) != 1 || locations[0].PickupOpen != enabled {
			t.Fatalf("admin switch should show %v, got %v (%v)", enabled, locations, err)
		}
		current, err := st.SettingsForLocationWithClosure(ctx, core.CurrentLocation)
		if err != nil || current.PickupEnabled != enabled {
			t.Fatalf("checkout should match admin switch, got %v (%v)", current.PickupEnabled, err)
		}
		if _, err := st.SetPickupLocationOpen(ctx, admin, core.CurrentLocation, !enabled); err != nil {
			t.Fatal(err)
		}
	}
}
