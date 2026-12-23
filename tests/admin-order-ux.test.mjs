import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { laneSwipe } from "../packages/staff-core/src/lane-swipe.ts";

import { parseNumberDraft } from "../apps/admin/src/number-draft.ts";
import { settingsInputFromSettings } from "../apps/admin/src/api.ts";

test("number draft stays empty while the admin replaces a price", () => {
  assert.equal(parseNumberDraft(""), undefined);
  assert.equal(parseNumberDraft("-"), undefined);
  assert.equal(parseNumberDraft("750"), 750);
});

test("admin settings requests omit response-only settings", () => {
  const settings = {
    timezone: "Europe/Belgrade",
    currency: "RSD",
    manual_day_off: false,
    day_off_banner: "",
    delivery_minimum_order_minor: 2000,
    delivery_enabled: true,
    schedule: [],
    flat_delivery_fee_minor: 0,
    support_text: "@support",
    support_phone: "",
    terms_url: "",
    max_item_quantity: 99,
    max_comment_length: 300,
    cash_enabled: true,
    card_enabled: false,
    crypto_enabled: false,
    cash_location_required: true,
    restaurant_latitude: 45.24197,
    restaurant_longitude: 19.808807,
    cash_location_radius_meters: 12000,
    cash_location_ttl_seconds: 180,
    cash_location_max_accuracy_meters: 200,
    pickup_enabled: true,
    pickup_address: "Restaurant",
    pickup_map_url: "",
    pickup_instructions_ru: "",
    pickup_instructions_sr: "",
    pickup_instructions_en: "",
    pickup_min_lead_minutes: 40,
    pickup_slot_minutes: 15,
    pickup_max_orders_per_slot: 3,
    pickup_last_time: "22:00",
    delivery_timing_enabled: false,
    delivery_min_lead_minutes: 30,
    delivery_slot_minutes: 30,
    delivery_max_orders_per_slot: 1,
    delivery_last_target_time: "21:00",
    version: 7,
  };

  const payload = settingsInputFromSettings(settings);
  assert.equal(payload.delivery_enabled, true);
  assert.equal(payload.version, 7);
  assert.equal("manual_day_off" in payload, false);
  assert.equal("delivery_minimum_order_minor" in payload, false);
  assert.equal("schedule" in payload, false);
});

test("admin active order rows render cached address and item composition", async () => {
  const source = await readFile(new URL("../apps/admin/src/App.tsx", import.meta.url), "utf8");
  assert.match(source, /function OrderRow\(\{ order, selected, onSelect \}/);
  assert.match(source, /order\.address \|\| "Адрес не указан"/);
  assert.match(source, /order\.items\.map/);
});

test("kitchen keeps a native Telegram link fallback", async () => {
  const source = await readFile(new URL("../apps/kitchen/src/App.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(openTelegramLink\(href\)\) event\.preventDefault\(\)/);
});

test("kitchen ready time uses one exact-time action and a compact bottom sheet", async () => {
  const source = await readFile(new URL("../apps/kitchen/src/App.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../apps/kitchen/src/styles.css", import.meta.url), "utf8");

  assert.match(source, /Когда будет готов\?/);
  assert.match(source, /Назначить время/);
  assert.match(source, /К какому времени будет готов\?/);
  assert.doesNotMatch(source, /<strong>Через…<\/strong>/);
  assert.doesNotMatch(source, /Другое время/);
  assert.match(source, /createPortal\(/);
  assert.match(source, /className="ready-time-sheet"/);
  assert.match(source, /className="ready-time-list"/);
  assert.match(source, /readyTimeOptions\(\)/);
  assert.match(source, /setMinutes\(Math\.floor\(first\.getMinutes\(\) \/ 5\) \* 5 \+ 5/);
  assert.match(source, /kitchen_queue_position/);
  assert.doesNotMatch(source, /<small>Кухня<\/small>/);
  assert.match(source, /onEstimateReady\(order, undefined, option\.at\)/);
  assert.match(styles, /\.ready-time-backdrop/);
  assert.match(styles, /\.ready-time-sheet/);
  assert.match(styles, /\.ready-time-list/);
});

test("public checkout supports ASAP and scheduled delivery", async () => {
  const client = await readFile(new URL("../apps/client/src/App.tsx", import.meta.url), "utf8");
  const kitchen = await readFile(new URL("../apps/kitchen/src/App.tsx", import.meta.url), "utf8");

  assert.match(client, /Заказ сразу передан кухне/);
  assert.match(client, /deliverySlots\?\.asap &&\s*<small>\{deliveryQueuePositionText\(deliverySlots\.asap\.queue_position/);
  assert.match(client, /order\.kitchen_queue_position/);
  assert.match(client, /Ваш заказ \$\{projected \? "будет " : ""\}в очереди №\$\{safePosition\}/);
  assert.match(client, /order\.delivery_time_mode === "SCHEDULED"/);
  assert.match(client, /delivery_time_mode: deliverySelected \? \(scheduledDelivery \? "SCHEDULED" : "ASAP"\) : undefined/);
  assert.match(client, /delivery_requested_at: deliverySelected && scheduledDelivery \? draft\.deliveryRequestedAt : undefined/);
  assert.match(client, /slots\.filter\(slot => slot\.available\)/);
  assert.match(client, /onDraft\(\{ deliveryTimeMode: "SCHEDULED", deliveryRequestedAt: slot\.target_at \}\)/);
  assert.doesNotMatch(client, /Один заказ занимает 30 минут/);
  assert.match(client, /Ваш заказ/);
  assert.doesNotMatch(client, /Ожидание увеличится примерно на/);
  assert.doesNotMatch(client, /deliverySlots\.asap\.wait_minutes/);
  assert.match(kitchen, /Очередь/);
  assert.match(kitchen, /Ко времени/);
  assert.match(kitchen, /delivery_target_at/);
  assert.match(kitchen, /order\.kitchen_queue_position/);
  assert.doesNotMatch(kitchen, /Очередь \+\{order\.delivery_queue_delay_minutes\}/);
});

test("checkout readiness includes required delivery address before enabling submit", async () => {
  const source = await readFile(new URL("../apps/client/src/App.tsx", import.meta.url), "utf8");
  assert.match(source, /const addressReady = !deliverySelected \|\| Boolean\(draft\.street\.trim\(\) && draft\.houseNumber\.trim\(\)\)/);
  assert.match(source, /disabled=\{!canSubmit\}/);
});

test("checkout summary prefers the current server calculation snapshot", async () => {
  const source = await readFile(new URL("../apps/client/src/App.tsx", import.meta.url), "utf8");
  assert.match(source, /calculation\?\.total_minor \?\? total/);
  assert.match(source, /calculation\?\.subtotal_minor \?\? subtotal/);
});

test("checkout keeps all compact sections in one vertical flow", async () => {
  const source = await readFile(new URL("../apps/client/src/App.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../apps/client/src/styles.css", import.meta.url), "utf8");

  assert.doesNotMatch(source, /checkoutStep|setCheckoutStep/);
  assert.doesNotMatch(source, /className="checkout-progress"/);
  assert.doesNotMatch(source, /className="checkout-step-summary"/);
  assert.match(source, /inCart \? \([\s\S]+?<Cart lines=[\s\S]+?<Checkout/);
  assert.match(source, /className="order-comment"/);
  assert.match(styles, /\.checkout-action-bar/);
  assert.doesNotMatch(source, /payment-coming-soon|checkout-stage-title/);
  assert.doesNotMatch(styles, /\.checkout-progress/);
  assert.doesNotMatch(styles, /\.checkout-step-summary/);
});

test("admin home ready queue matches the combined ready filter", async () => {
  const source = await readFile(new URL("../apps/admin/src/App.tsx", import.meta.url), "utf8");
  assert.match(source, /<span>Готово<\/span>/);
  assert.match(source, /const readyOrders = dashboard\.out_for_delivery \+ dashboard\.ready_for_pickup/);
  assert.match(source, /onOpenOrders\("ready"\)[\s\S]*?<span>Готово<\/span><strong>\{readyOrders\}/);
  assert.doesNotMatch(source, /<span>Самовывоз готов<\/span>/);
});

test("staff swipes ignore taps, vertical scroll, controls and cancelled gestures", () => {
  const lanes = [];
  const swipe = laneSwipe(next => lanes.push(next));
  const start = (control = false) => swipe.onTouchStart({
    target: { closest: () => control },
    touches: [{ clientX: 150, clientY: 100 }],
  });
  const end = (clientX, clientY = 100) => swipe.onTouchEnd({ changedTouches: [{ clientX, clientY }] });
  start();
  end(145);
  start();
  end(40, 270);
  start(true);
  end(30);
  start();
  swipe.onTouchCancel();
  end(270);
  assert.deepEqual(lanes, []);
  start();
  end(30);
  end(30);
  start();
  end(270);
  assert.deepEqual(lanes, [true, false]);
});
