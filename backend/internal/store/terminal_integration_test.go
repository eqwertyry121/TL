package store_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/eqwertyry121/TL/backend/internal/config"
	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/eqwertyry121/TL/backend/internal/httpapi"
	"github.com/eqwertyry121/TL/backend/internal/store"
)

func TestTerminalDeliveryAndCourierContact(t *testing.T) {
	ctx := context.Background()
	st, pool := newDeliveryStore(t, ctx)
	defer pool.Close()
	admin := bootstrapOwnerSession(t, ctx, st)
	kitchen, courier := admin, admin
	kitchen.ActiveRole = core.RoleKitchen
	courier.ActiveRole = core.RoleCourier
	now := deliveryTestMorning()
	client, input := prepareCashOrderForCart(t, ctx, st, clientTelegramID, "+38160111222", "Test street 1", []core.CartItemInput{{ItemID: classicKhinkaliID, Quantity: 5}}, now)
	input.PaymentMethod = core.PaymentTerminal
	save := func(key string) (core.Order, error) {
		return st.CreateCashOrder(ctx, client, input, key, "request-"+key, now)
	}
	if _, err := save("terminal-off"); !errors.Is(err, core.ErrTerminalUnavailable) {
		t.Fatalf("initially disabled: %v", err)
	}
	if err := st.SetTerminalEnabled(ctx, client, "delivery", true); !errors.Is(err, core.ErrForbidden) {
		t.Fatalf("client changed terminal: %v", err)
	}
	if err := st.SetTerminalEnabled(ctx, admin, "telep", true); !errors.Is(err, core.ErrInvalidInput) {
		t.Fatalf("retired location: %v", err)
	}
	routes := httpapi.New(config.Config{Env: "test", NotificationDryRun: true}, st).Routes()
	call := func(session core.Session, method, path, body string, want int, contains string) {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+session.Token)
		req.Header.Set("Content-Type", "application/json")
		result := httptest.NewRecorder()
		routes.ServeHTTP(result, req)
		if result.Code != want || !strings.Contains(result.Body.String(), contains) {
			t.Fatalf("%s: status %d, expected %d containing %q", path, result.Code, want, contains)
		}
	}
	call(client, http.MethodPut, "/admin/location-terminal", `{"location":"delivery","enabled":true}`, 403, "FORBIDDEN")
	call(admin, http.MethodPut, "/admin/location-terminal", `{"location":"delivery","enabled":true}`, 200, `"terminal_enabled":true`)
	call(admin, http.MethodGet, "/admin/schedule?location=delivery", "", 200, `"terminal_enabled":true`)
	call(client, http.MethodGet, "/runtime?location=delivery", "", 200, `"terminal"`)
	for _, location := range []string{"delivery", "podbara"} {
		settings, err := st.SettingsForLocationWithClosure(ctx, location)
		if err != nil || settings.TerminalEnabled != (location == "delivery") {
			t.Fatalf("not independent: %s %v", location, err)
		}
	}
	input.PaymentMethod = core.PaymentCard
	if _, err := save("online-denied"); !errors.Is(err, core.ErrPaymentNotConfirmed) {
		t.Fatalf("online checkout: %v", err)
	}
	input.PaymentMethod = core.PaymentTerminal
	order, err := save("terminal-deli")
	if err != nil || order.PaymentStatus != core.PaymentTerminalPending || order.PaymentMethod != core.PaymentTerminal {
		t.Fatalf("unpaid order: %s %s %v", order.PaymentMethod, order.PaymentStatus, err)
	}
	call(admin, http.MethodPut, "/admin/location-terminal", `{"location":"delivery","enabled":false}`, 200, `"terminal_enabled":false`)
	call(client, http.MethodGet, "/runtime?location=delivery", "", 200, `"enabled_payments":["cash"]`)
	if replay, err := save("terminal-deli"); err != nil || replay.ID != order.ID {
		t.Fatalf("replay: %v", err)
	}
	if _, err := save("terminal-stale"); !errors.Is(err, core.ErrTerminalUnavailable) {
		t.Fatalf("stale checkout: %v", err)
	}
	if _, err := st.CourierContact(ctx, courier, order.ID); !errors.Is(err, core.ErrOrderStatusConflict) {
		t.Fatalf("order still on kitchen: %v", err)
	}
	ready, err := st.MarkReady(ctx, kitchen, order.ID, "terminal-ready", "ready-hash", order.Version)
	if err != nil || ready.PaymentStatus != core.PaymentTerminalPending {
		t.Fatalf("ready: %s %v", ready.PaymentStatus, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE users SET username='' WHERE id=$1`, client.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CourierContact(ctx, client, order.ID); !errors.Is(err, core.ErrForbidden) {
		t.Fatalf("client accessed contact: %v", err)
	}
	target, err := st.CourierContact(ctx, courier, order.ID)
	if err != nil || target.ClientID != client.TelegramUserID || target.Number != int(order.PublicNumber) || target.Locale != "ru" {
		t.Fatalf("missing contact without username: %v", err)
	}
	staff, _, err := st.CreateSession(ctx, core.User{ID: admin.UserID, TelegramUserID: admin.TelegramUserID}, core.RoleCourier, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	path := "/courier/orders/" + order.ID.String() + "/contact"
	call(client, http.MethodPost, path, `{"action":"request"}`, 403, "FORBIDDEN")
	call(staff, http.MethodPost, path, `{"action":"profile","chat_id":1}`, 400, "INVALID_INPUT")
	call(staff, http.MethodPost, path, `{"action":"profile"}`, 200, "preview")
	call(staff, http.MethodPost, path, `{"action":"request"}`, 200, "preview")
	call(staff, http.MethodPost, path, `{"action":"request"}`, 429, "RATE_LIMITED")
	if _, err := st.UpsertTelegramUser(ctx, core.User{TelegramUserID: client.TelegramUserID, Username: "guest_new", LanguageCode: "ru"}); err != nil {
		t.Fatal(err)
	}
	call(staff, http.MethodGet, "/courier/orders", "", 200, `"client_username":"guest_new"`)
	if _, err := st.MarkDelivered(ctx, courier, order.ID, "deli-unpaid", "unpaid-hash", ready.Version, false); !errors.Is(err, core.ErrOrderStatusConflict) {
		t.Fatalf("no confirmation: %v", err)
	}
	delivered, err := st.MarkDelivered(ctx, courier, order.ID, "deli-paid", "paid-hash", ready.Version, true)
	if err != nil || delivered.PaymentStatus != core.PaymentPaid {
		t.Fatalf("confirmation: %s %v", delivered.PaymentStatus, err)
	}
	if _, err := st.CourierContact(ctx, courier, order.ID); !errors.Is(err, core.ErrOrderStatusConflict) {
		t.Fatalf("contact after handoff: %v", err)
	}
	call(staff, http.MethodPost, path, `{"action":"profile"}`, 409, "ORDER_STATUS_CONFLICT")
}

func TestTerminalPickup(t *testing.T) {
	ctx := context.Background()
	st, pool := newIntegrationStore(t, ctx)
	defer pool.Close()
	admin := bootstrapOwnerSession(t, ctx, st)
	kitchen := admin
	kitchen.ActiveRole = core.RoleKitchen
	client := clientSession(t, ctx, st, clientTelegramID)
	now := deliveryTestMorning().Add(6 * time.Hour)
	calc, err := st.CalculateForMenu(ctx, client, []core.CartItemInput{{ItemID: classicKhinkaliID, Quantity: 5}}, core.FulfillmentPickup, store.DeliveryTimingInput{}, now, "podbara")
	if err != nil {
		t.Fatal(err)
	}
	challenge, err := st.CreateCashLocationChallenge(ctx, client, store.CreateCashLocationChallengeInput{CalculationToken: calc.Token}, now, true)
	if err != nil {
		t.Fatal(err)
	}
	slots, err := st.PickupSlots(ctx, client, now)
	if err != nil || len(slots.Slots) == 0 {
		t.Fatalf("slots: %v", err)
	}
	input := store.CreateOrderInput{CalculationToken: calc.Token, CashLocationChallengeID: challenge.ID.String(), FulfillmentType: core.FulfillmentPickup, MenuLocationCode: "podbara", PickupLocationCode: "podbara", PickupAt: &slots.Slots[0].PickupAt, PaymentMethod: core.PaymentTerminal, TermsAccepted: true, Locale: "ru"}
	if err := st.SetTerminalEnabled(ctx, admin, "podbara", true); err != nil {
		t.Fatal(err)
	}
	order, err := st.CreateCashOrder(ctx, client, input, "pickup-terminal", "pickup-hash", now)
	if err != nil || order.PaymentStatus != core.PaymentTerminalPending {
		t.Fatalf("pickup: %s %v", order.PaymentStatus, err)
	}
	ready, err := st.MarkReady(ctx, kitchen, order.ID, "pickup-terminal-ready", "ready-hash", order.Version)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.MarkPickupCollected(ctx, kitchen, order.ID, "pickup-unpaid", "unpaid-hash", ready.Version, false); !errors.Is(err, core.ErrOrderStatusConflict) {
		t.Fatalf("no confirmation: %v", err)
	}
	collected, err := st.MarkPickupCollected(ctx, kitchen, order.ID, "pickup-paid", "paid-hash", ready.Version, true)
	if err != nil || collected.PaymentStatus != core.PaymentPaid {
		t.Fatalf("confirmation: %s %v", collected.PaymentStatus, err)
	}
}
