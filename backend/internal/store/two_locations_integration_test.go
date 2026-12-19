package store_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/eqwertyry121/TL/backend/internal/store"
	"github.com/google/uuid"
)

func TestDeliveryKitchenAccessAndDispatch(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()

	admin := bootstrapOwnerSession(t, ctx, st)
	if _, err := pool.Exec(ctx, `UPDATE app_settings SET cash_location_required=false,delivery_enabled=true,
		delivery_minimum_order_minor=0,delivery_last_target_time='12:30'`); err != nil {
		t.Fatal(err)
	}
	_, err := st.UpdateDeliveryLocation(ctx, admin, store.DeliveryLocationSettings{
		Location: "delivery", DispatchAddress: "Test kitchen 1", Enabled: true, FeeMinor: 250, PrepMinutes: 30, OpenTime: "10:00", CutoffTime: "22:00",
	})
	if err != nil {
		t.Fatal(err)
	}
	category, err := st.CreateCategory(ctx, admin, store.UpsertCategoryInput{LocationCode: "delivery", TitleRU: "Delivery", Visible: true})
	if err != nil {
		t.Fatal(err)
	}
	item, err := st.CreateMenuItem(ctx, admin, store.UpsertMenuItemInput{
		CategoryID: category.ID, TitleRU: "Delivery test dish", PriceMinor: 900, Visible: true, MinQuantity: 1,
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
	slots, err := st.DeliverySlotsForLocation(ctx, first, evening, "delivery")
	if err != nil || slots.ASAP == nil {
		t.Fatalf("Delivery's later cutoff must apply independently: %+v, %v", slots, err)
	}
	order, err := makeOrder(first, "delivery", item.ID)
	if err != nil || order.DispatchAddress != "Test kitchen 1" || order.DeliveryFeeMinor != 250 {
		t.Fatalf("Delivery delivery got %+v, %v", order, err)
	}
	report, err := st.FulfillmentHealth(ctx, admin, now)
	if err != nil || len(report) != 1 || report[0]["location"] != "delivery" || report[0]["fulfillment_type"] != "delivery" {
		t.Fatalf("expected Delivery delivery in fulfillment health: %+v, %v", report, err)
	}
	if _, err := makeOrder(second, "podbara", classicKhinkaliID); !errors.Is(err, core.ErrDeliveryUnavailable) {
		t.Fatalf("Podbara must not accept deliveries: %v", err)
	}
	kitchen := admin
	kitchen.ActiveRole = core.RoleKitchen
	if _, err := pool.Exec(ctx, `UPDATE staff SET kitchen_locations=ARRAY['podbara'] WHERE telegram_user_id=$1 AND role='KITCHEN'`, admin.TelegramUserID); err != nil {
		t.Fatal(err)
	}
	orders, err := st.KitchenOrders(ctx, kitchen)
	if err != nil || len(orders) != 0 {
		t.Fatalf("Podbara kitchen sees Delivery's order: %+v, %v", orders, err)
	}
	if _, err := st.MarkReady(ctx, kitchen, order.ID, "wrong-kitchen", "wrong", order.Version); !errors.Is(err, core.ErrForbidden) {
		t.Fatalf("Podbara kitchen can update a Delivery order: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE staff SET kitchen_locations=ARRAY['delivery'] WHERE telegram_user_id=$1 AND role='KITCHEN'`, admin.TelegramUserID); err != nil {
		t.Fatal(err)
	}
	ready, err := st.MarkReady(ctx, kitchen, order.ID, "correct-kitchen", "right", order.Version)
	if err != nil || ready.FulfillmentStatus != core.StatusOutForDelivery {
		t.Fatalf("Delivery kitchen cannot mark ready: %+v, %v", ready, err)
	}
}

func TestDeliveryMenuAndFreeThreshold(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	admin := bootstrapOwnerSession(t, ctx, st)
	client := clientSession(t, ctx, st, 7000306201)
	now := time.Now().UTC()
	if _, err := pool.Exec(ctx, "UPDATE app_settings SET timezone=$1,cash_location_required=false", middayTestTimezone(now)); err != nil {
		t.Fatal(err)
	}

	// One independent copy per visible or hidden non-archived category and dish.
	snapshot := func(code string) []string {
		t.Helper()
		var rows []string
		err := pool.QueryRow(ctx, `SELECT array_agg((c.title_ru,c.title_sr,c.title_en,c.visible,c.sort_order,m.title_ru,m.title_sr,m.title_en,m.price_minor,m.discount_percent,m.photo_path,m.visible,m.min_quantity,m.description_ru,m.weight_text,m.allergen_text_ru)::text ORDER BY 1)
		FROM categories c LEFT JOIN menu_items m ON m.category_id=c.id AND NOT m.archived WHERE NOT c.archived AND c.location_code=$1`, code).Scan(&rows)
		if err != nil || len(rows) == 0 {
			t.Fatalf("menu %s: %v", code, err)
		}
		slices.Sort(rows)
		return rows
	}
	original := snapshot("podbara")
	if !slices.Equal(original, snapshot("delivery")) {
		t.Fatal("initial menus differ")
	}
	if _, err := pool.Exec(ctx, `UPDATE menu_items m SET price_minor=price_minor+1 FROM categories c WHERE m.category_id=c.id AND c.location_code='delivery'`); err != nil {
		t.Fatal(err)
	}
	changed := snapshot("delivery")
	migration, err := os.ReadFile("../../migrations/073_delivery_kitchen.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(migration)); err != nil {
		t.Fatal(err)
	}
	if slices.Equal(original, changed) || !slices.Equal(original, snapshot("podbara")) || !slices.Equal(changed, snapshot("delivery")) {
		t.Fatal("copy not independent or migration duplicated entries")
	}

	policy, err := st.DeliveryLocation(ctx, "delivery")
	if err != nil || policy.Enabled || policy.FeeMinor != 500 || policy.FreeFromMinor != 3000 || policy.MinimumMinor != 0 || policy.DispatchAddress != "" {
		t.Fatalf("initial delivery: %+v %v", policy, err)
	}
	category, err := st.CreateCategory(ctx, admin, store.UpsertCategoryInput{LocationCode: "delivery", TitleRU: "Test", Visible: true})
	if err != nil {
		t.Fatal(err)
	}
	makeItem := func(price int) core.CartItemInput {
		t.Helper()
		item, err := st.CreateMenuItem(ctx, admin, store.UpsertMenuItemInput{CategoryID: category.ID, TitleRU: fmt.Sprintf("Dish %d", price), PriceMinor: price, Visible: true, MinQuantity: 1})
		if err != nil {
			t.Fatal(err)
		}
		return core.CartItemInput{ItemID: item.ID, Quantity: 1}
	}
	base := makeItem(2800)
	calc := func(item core.CartItemInput) (core.Calculation, error) {
		return st.CalculateForMenu(ctx, client, []core.CartItemInput{item}, core.FulfillmentDelivery, store.DeliveryTimingInput{}, now, "delivery")
	}
	if _, err := calc(base); !errors.Is(err, core.ErrDeliveryUnavailable) {
		t.Fatalf("closed delivery: %v", err)
	}
	if _, err := st.CalculateForMenu(ctx, client, []core.CartItemInput{base}, core.FulfillmentPickup, store.DeliveryTimingInput{}, now, "delivery"); !errors.Is(err, core.ErrPickupUnavailable) {
		t.Fatalf("delivery pickup: %v", err)
	}
	if err := st.SetLocationDeliveryEnabled(ctx, admin, "delivery", true); err != nil {
		t.Fatal(err)
	}
	policy.PreserveEnabled = true
	policy.DispatchAddress = "Test kitchen 42"
	if _, err := st.UpdateDeliveryLocation(ctx, admin, policy); err != nil {
		t.Fatal(err)
	}
	stored, err := st.DeliveryLocation(ctx, "delivery")
	if err != nil || !stored.Enabled || stored.FeeMinor != 500 || stored.FreeFromMinor != 3000 || stored.DispatchAddress != policy.DispatchAddress {
		t.Fatalf("saved policy: %+v, %v", stored, err)
	}
	if err := st.SetLocationDayOff(ctx, admin, "podbara", true, now); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ price, fee int }{{200, 500}, {2999, 500}, {3000, 0}, {3001, 0}} {
		q, err := calc(makeItem(tc.price))
		if err != nil || q.DeliveryFeeMinor != tc.fee || q.TotalMinor != tc.price+tc.fee {
			t.Fatalf("subtotal %d: %+v %v", tc.price, q, err)
		}
	}
	q, err := calc(base)
	if err != nil {
		t.Fatal(err)
	}
	input := store.CreateOrderInput{CalculationToken: q.Token, MenuLocationCode: "delivery", Address: "Novi Sad, Test 4", FulfillmentType: core.FulfillmentDelivery, TermsAccepted: true}
	if err := st.SetLocationDeliveryEnabled(ctx, admin, "delivery", false); err != nil {
		t.Fatal(err)
	}
	if _, err = st.CreateCashOrder(ctx, client, input, "delivery-closed-key", "order-hash", now); !errors.Is(err, core.ErrDeliveryUnavailable) {
		t.Fatalf("closed after quote: %v", err)
	}
	if err := st.SetLocationDeliveryEnabled(ctx, admin, "delivery", true); err != nil {
		t.Fatal(err)
	}
	order, err := st.CreateCashOrder(ctx, client, input, "delivery-base-key", "order-hash", now)
	if err != nil || order.TotalMinor != 3300 || !order.CanAddItems {
		t.Fatalf("create: %v %d %s", err, order.TotalMinor, order.AddItemsReason)
	}
	for _, tc := range []struct{ price, total int }{{199, 3499}, {200, 3000}} {
		extra, err := st.CalculateAddition(ctx, client, order.ID, []core.CartItemInput{makeItem(tc.price)}, now.Add(time.Minute))
		if err != nil || extra.OrderTotalMinor != tc.total {
			t.Fatalf("addition %d: %+v %v", tc.price, extra, err)
		}
		if tc.price != 200 {
			continue
		}
		add := store.AddOrderItemsInput{CalculationToken: extra.Token, ExpectedVersion: order.Version}
		for i := 0; i < 2; i++ {
			order, err = st.AddOrderItems(ctx, client, order.ID, add, "delivery-add-key", "addition-hash", now.Add(time.Minute))
			if err != nil || order.TotalMinor != 3000 || order.DeliveryFeeMinor != 0 || order.SubtotalMinor != 3000 {
				t.Fatalf("addition %d: total %d fee %d err %v", i, order.TotalMinor, order.DeliveryFeeMinor, err)
			}
		}
	}
	if _, err := pool.Exec(ctx, `UPDATE staff SET kitchen_locations=ARRAY['delivery'] WHERE role='KITCHEN' AND telegram_user_id=$1`, admin.TelegramUserID); err != nil {
		t.Fatal(err)
	}
	kitchen, courier := admin, admin
	kitchen.ActiveRole = core.RoleKitchen
	courier.ActiveRole = core.RoleCourier
	if err := st.SetLocationDeliveryEnabled(ctx, admin, "delivery", false); err != nil {
		t.Fatal(err)
	}
	if _, err = st.MarkReady(ctx, kitchen, order.ID, "delivery-ready-key", "ready-hash", order.Version); err != nil {
		t.Fatal(err)
	}
	orders, err := st.CourierOrders(ctx, courier)
	if err != nil || len(orders) != 1 || orders[0].DispatchAddress != policy.DispatchAddress || orders[0].TotalMinor != 3000 {
		t.Fatalf("courier order: %v count %d", err, len(orders))
	}
	finished, err := st.MarkDelivered(ctx, courier, order.ID, "delivery-done-key", "done-hash", orders[0].Version, false)
	if err != nil || finished.TotalMinor != 3000 || finished.FulfillmentStatus != core.StatusDelivered {
		t.Fatalf("delivered: %v, status %s", err, finished.FulfillmentStatus)
	}
}
