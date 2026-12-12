package store_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/eqwertyry121/TL/backend/internal/store"
	"github.com/google/uuid"
)

func TestTwoKitchensShareOneCourier(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	seedLegacyLocations(t, ctx, pool)
	admin := bootstrapOwnerSession(t, ctx, st)
	if _, err := pool.Exec(ctx, `UPDATE app_settings SET cash_location_required=false,delivery_enabled=true,
		delivery_minimum_order_minor=0,delivery_last_target_time='12:30'`); err != nil {
		t.Fatal(err)
	}
	_, err := st.UpdateDeliveryLocation(ctx, admin, store.DeliveryLocationSettings{
		Location: "podbara", Enabled: true, FeeMinor: 250, PrepMinutes: 30, OpenTime: "10:00", CutoffTime: "22:00",
	})
	if err != nil {
		t.Fatal(err)
	}
	category, err := st.CreateCategory(ctx, admin, store.UpsertCategoryInput{LocationCode: "podbara", TitleRU: "Delivery", Visible: true})
	if err != nil {
		t.Fatal(err)
	}
	item, err := st.CreateMenuItem(ctx, admin, store.UpsertMenuItemInput{
		CategoryID: category.ID, TitleRU: "Podbara test dish", PriceMinor: 900, Visible: true, MinQuantity: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	belgrade, err := time.LoadLocation("Europe/Belgrade")
	if err != nil {
		t.Fatal(err)
	}
	today := time.Now().In(belgrade).AddDate(0, 0, 1)
	now := time.Date(today.Year(), today.Month(), today.Day(), 12, 0, 0, 0, belgrade)
	makeOrder := func(session core.Session, location string, id uuid.UUID) (core.Order, error) {
		quote, err := st.CalculateForMenu(ctx, session, []core.CartItemInput{{ItemID: id, Quantity: 2}},
			core.FulfillmentDelivery, store.DeliveryTimingInput{}, now, location)
		if err != nil {
			return core.Order{}, err
		}
		return st.CreateCashOrder(ctx, session, store.CreateOrderInput{
			CalculationToken: quote.Token, MenuLocationCode: location, Address: "Novi Sad, test address 12",
			FulfillmentType: core.FulfillmentDelivery, TermsAccepted: true,
		}, "two-kitchen-"+location, "body-"+location, now)
	}
	first := clientSession(t, ctx, st, 7000000301)
	second := clientSession(t, ctx, st, 7000000302)
	evening := time.Date(today.Year(), today.Month(), today.Day(), 20, 0, 0, 0, belgrade)
	slots, err := st.DeliverySlotsForLocation(ctx, first, evening, "podbara")
	if err != nil || slots.ASAP == nil {
		t.Fatalf("Podbara's later cutoff must apply independently: %+v, %v", slots, err)
	}
	order, err := makeOrder(first, "podbara", item.ID)
	if err != nil || order.DispatchAddress != "Temerinska 44" || order.DeliveryFeeMinor != 250 {
		t.Fatalf("Podbara delivery got %+v, %v", order, err)
	}
	report, err := st.FulfillmentHealth(ctx, admin, now)
	if err != nil || len(report) != 1 || report[0]["location"] != "podbara" || report[0]["fulfillment_type"] != "delivery" {
		t.Fatalf("expected Podbara delivery in fulfillment health: %+v, %v", report, err)
	}
	if _, err := makeOrder(second, "telep", classicKhinkaliID); !errors.Is(err, core.ErrDeliveryTimingUnavailable) {
		t.Fatalf("Telep must not reuse the reserved courier slot: %v", err)
	}
	kitchen := admin
	kitchen.ActiveRole = core.RoleKitchen
	if _, err := pool.Exec(ctx, `UPDATE staff SET kitchen_locations=ARRAY['telep'] WHERE telegram_user_id=$1 AND role='KITCHEN'`, admin.TelegramUserID); err != nil {
		t.Fatal(err)
	}
	orders, err := st.KitchenOrders(ctx, kitchen)
	if err != nil || len(orders) != 0 {
		t.Fatalf("Telep kitchen sees Podbara's order: %+v, %v", orders, err)
	}
	if _, err := st.MarkReady(ctx, kitchen, order.ID, "wrong-kitchen", "wrong", order.Version); !errors.Is(err, core.ErrForbidden) {
		t.Fatalf("Telep kitchen can update a Podbara order: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE staff SET kitchen_locations=ARRAY['podbara'] WHERE telegram_user_id=$1 AND role='KITCHEN'`, admin.TelegramUserID); err != nil {
		t.Fatal(err)
	}
	ready, err := st.MarkReady(ctx, kitchen, order.ID, "correct-kitchen", "right", order.Version)
	if err != nil || ready.FulfillmentStatus != core.StatusOutForDelivery {
		t.Fatalf("Podbara kitchen cannot mark ready: %+v, %v", ready, err)
	}
}
