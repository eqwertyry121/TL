import type { AdminCategory, AdminMenuItem, Category, MenuLocationCode, Order, Reservation, ReservationAvailability, RestaurantLocation, Runtime, ScheduleDay, Settings } from "@tk-delivery/api-client/generated";
import { demoCategories, demoRuntime } from "./fixtures";
import { demoReservationLocations, loadDemoPodbaraSchedule } from "@tk-delivery/api-client/reservation-locations";
import { rawInitData, telegramUser } from "./telegram";
import type { Api, Calculation, CashLocationChallenge, ClientBootstrapData, CreateOrderInput, Locale, Session } from "./types";

const demoOrdersKey = "tk-client-demo-orders-v1";
const demoCalculationsKey = "tk-client-demo-calculations-v1";
const demoMenuKey = "tk-admin-demo-menu-v6";
const demoSettingsKey = "tk-admin-demo-settings-v1";
const demoReservationKey = "tk-client-demo-reservation-v1";
const getCache = new Map<string, { etag: string; payload: unknown }>();
const getCacheLimit = 64;

export function createApi(location: MenuLocationCode = "podbara"): Api {
  const appEnv = import.meta.env.VITE_APP_ENV || (import.meta.env.PROD ? "production" : "development");
  const demoMode = import.meta.env.VITE_DEMO_MODE === "true" && appEnv !== "production";
  const baseURL = import.meta.env.VITE_API_BASE_URL || "";
  if (demoMode || (appEnv !== "production" && !baseURL)) return demoApi(location);
  if (!baseURL) return unconfiguredApi();
  return realApi(baseURL, location);
}

function realApi(baseURL: string, location: MenuLocationCode): Api {
  const authenticate = async (_locale: Locale) => {
    const response = await post(`${baseURL}/api/v1/auth/telegram`, {
      audience: "client",
      role: "CLIENT",
      init_data: rawInitData(),
    });
    return response.session;
  };
  return {
    mode: "real",
    locations: (signal) => get(`${baseURL}/api/v1/locations`, undefined, signal),
    async bootstrap(locale) {
      try {
        return await post(`${baseURL}/api/v1/bootstrap/client`, {
          locale,
          location_code: location,
          init_data: rawInitData(),
        });
      } catch (err) {
        if (!isMissingEndpoint(err)) throw err;
      }

      const [runtime, menu] = await Promise.all([
        get(`${baseURL}/api/v1/runtime?location=${location}`),
        get(`${baseURL}/api/v1/menu?locale=${locale}&location=${location}`),
      ]);
      const fallback = {
        runtime,
        categories: menu.categories,
        menu_revision: menu.menu_revision ?? 0,
        orders: [],
        contact: { verified: false },
      } satisfies ClientBootstrapData;
      if (!rawInitData()) return fallback;
      const session = await authenticate(locale);
      return { ...fallback, session };
    },
    authenticate,
    runtime: (signal) => get(`${baseURL}/api/v1/runtime?location=${location}`, undefined, signal),
    menu: (locale) => get(`${baseURL}/api/v1/menu?locale=${locale}&location=${location}`),
    calculate: (token, items, fulfillmentType, timing = {}) => post(`${baseURL}/api/v1/orders/calculate`, { items, fulfillment_type: fulfillmentType, menu_location_code: location, ...timing }, token),
    deliverySlots: (token) => get(`${baseURL}/api/v1/delivery/slots?location=${location}`, token),
    pickupSlots: (token) => get(`${baseURL}/api/v1/pickup/slots?location=${location}`, token),
    calculateAddition: (token, orderId, items) => post(`${baseURL}/api/v1/orders/${orderId}/addition/calculate`, { items }, token),
    contact: (token) => get(`${baseURL}/api/v1/contact`, token),
    createCashLocationChallenge: (token, input) => post(`${baseURL}/api/v1/cash-location/challenges`, input, token),
    getCashLocationChallenge: (token, id, signal) => get(`${baseURL}/api/v1/cash-location/challenges/${id}`, token, signal),
    verifyCashLocationChallenge: (token, id, input) => post(`${baseURL}/api/v1/cash-location/challenges/${id}/telegram-webapp-location`, input, token),
    createOrder: (token, input, idempotencyKey) =>
      post(`${baseURL}/api/v1/orders`, { ...input, menu_location_code: location }, token, { "Idempotency-Key": idempotencyKey }),
    addOrderItems: (token, orderId, input, idempotencyKey) =>
      post(`${baseURL}/api/v1/orders/${orderId}/addition`, input, token, { "Idempotency-Key": idempotencyKey }),
    getOrder: (token, id, signal) => get(`${baseURL}/api/v1/orders/${id}`, token, signal),
    listOrders: (token, filter = {}, signal) => get(`${baseURL}/api/v1/orders?${new URLSearchParams(clean(filter))}`, token, signal),
		reservationLocations: (token, signal) => get(`${baseURL}/api/v1/reservations/locations`, token, signal),
		reservationAvailability: (token, location, guests, signal) => get(`${baseURL}/api/v1/reservations/availability?location=${encodeURIComponent(location)}&guests=${guests}`, token, signal),
		myReservation: (token, signal) => get(`${baseURL}/api/v1/reservations/mine?precision=15`, token, signal),
		createReservation: (token, input, idempotencyKey) => post(`${baseURL}/api/v1/reservations`, input, token, { "Idempotency-Key": idempotencyKey }),
		cancelReservation: (token, id) => post(`${baseURL}/api/v1/reservations/${id}/cancel`, {}, token),
		productEvents: async (token, events) => { await post(`${baseURL}/api/v1/analytics/events`, { events }, token); },
  };
}

function demoApi(location: MenuLocationCode): Api {
  const authenticate = async () => {
    const profile = demoTelegramProfile();
    return {
      token: "demo-client-token",
      telegram_user_id: profile.telegram_user_id,
      username: profile.username,
      first_name: profile.first_name,
      photo_url: profile.photo_url,
      delivery_timing_access: true,
      active_role: "CLIENT",
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    } satisfies Session;
  };
  return {
    mode: "demo",
    async locations() {
      return { locations: demoReservationLocations().filter(entry => entry.code === "podbara").map(({ name, address }) => ({ code: "podbara", name, address } satisfies RestaurantLocation)) };
    },
    async bootstrap() {
      const session = await authenticate();
      return {
        session,
        roles: ["CLIENT"],
        runtime: await this.runtime(),
        categories: loadDemoCategories(location),
        menu_revision: 1,
        orders: [],
        contact: { verified: false },
      };
    },
    authenticate,
    async runtime() {
      return { ...loadDemoRuntime(location), server_time: new Date().toISOString() };
    },
    async menu() {
      return { categories: loadDemoCategories(location) };
    },
    async calculate(_token, items, fulfillmentType, timing = {}) {
      const runtime = loadDemoRuntime(location);
      if (fulfillmentType === "pickup" && location !== "podbara") throw apiError("PICKUP_UNAVAILABLE");
      if (fulfillmentType === "delivery" && !runtime.delivery_enabled) {
        throw apiError("DELIVERY_UNAVAILABLE");
      }
      const categories = loadDemoCategories(location);
      const lookup = menuLookup(categories);
      const calculationItems = items.map(({ item_id, quantity }) => {
        const item = lookup.get(item_id);
        const minQuantity = item?.min_quantity || 1;
        if (!item || quantity < minQuantity || quantity > 99) {
          throw apiError("INVALID_QUANTITY");
        }
      return {
          item_id,
          title: item.title,
          unit_price_minor: item.price_minor,
          quantity,
          line_total_minor: item.price_minor * quantity,
          version: item.version,
        };
      });
      const subtotal = calculationItems.reduce((sum, item) => sum + item.line_total_minor, 0);
      const fee = runtime.delivery_free_from_minor && subtotal >= runtime.delivery_free_from_minor ? 0 : runtime.flat_delivery_fee_minor;
      const calculation = {
        calculation_token: crypto.randomUUID(),
        items: calculationItems,
        fulfillment_type: fulfillmentType,
        subtotal_minor: subtotal,
        delivery_fee_minor: fee,
        total_minor: subtotal + fee,
        currency: "RSD",
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      } satisfies Calculation;
      if (fulfillmentType === "delivery" && runtime.delivery_timing_enabled) {
        const target = timing.delivery_requested_at || new Date(Date.now() + 40 * 60 * 1000).toISOString();
        Object.assign(calculation, { delivery_target_at: target, delivery_queue_delay_minutes: 0 });
      }
      saveDemoCalculation(calculation);
      return calculation;
    },
    async deliverySlots() {
      if (!loadDemoRuntime(location).delivery_enabled) throw apiError("DELIVERY_UNAVAILABLE");
      const first = new Date(Date.now() + 40 * 60 * 1000);
      first.setMinutes(Math.ceil(first.getMinutes() / 30) * 30, 0, 0);
      const slots = Array.from({ length: 6 }, (_, index) => {
        const at = new Date(first.getTime() + index * 30 * 60 * 1000);
        return { target_at: at.toISOString(), label: at.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }), available: true, queue_delay_minutes: 0 };
      });
      return { timezone: "Europe/Belgrade" as const, date: first.toISOString().slice(0, 10), asap: { target_at: slots[0].target_at, wait_minutes: 40, queue_delay_minutes: 0, queue_position: 1 }, slots };
    },
    async pickupSlots() {
      const settings = loadDemoSettings();
      if (location === "podbara") settings.schedule = loadDemoPodbaraSchedule();
      if (!settings.pickup_enabled) throw apiError("PICKUP_UNAVAILABLE");
      if (!demoAcceptingState(settings).ok) {
        return { timezone: settings.timezone, date: "", slots: [] };
      }
      const interval = settings.pickup_slot_minutes || 15;
      const start = new Date(Date.now() + (settings.pickup_min_lead_minutes || 40) * 60 * 1000);
      start.setMinutes(Math.ceil(start.getMinutes() / interval) * interval, 0, 0);
      const lastTime = location === "podbara" ? settings.schedule?.find((day) => day.day_of_week === zonedNowParts(settings.timezone).dayOfWeek)?.close_time : undefined;
      const slots = Array.from({ length: 12 }, (_, index) => {
        const value = new Date(start.getTime() + index * interval * 60 * 1000);
        return { pickup_at: value.toISOString(), label: value.toLocaleTimeString("ru-RU", { timeZone: settings.timezone, hour: "2-digit", minute: "2-digit" }) };
      }).filter((slot) => !lastTime || slot.label <= lastTime);
      return { timezone: settings.timezone, date: start.toISOString().slice(0, 10), slots };
    },
		async productEvents() {},
    async calculateAddition(_token, orderId, items) {
      const order = loadDemoOrders().find((entry) => entry.id === orderId);
      if (!order || order.fulfillment_status !== "NEW" || !["cash","terminal"].includes(order.payment_method) || order.latest_addition) {
        throw apiError("ORDER_STATUS_CONFLICT");
      }
      if (order.menu_location_code !== location || location === "telep") throw apiError("ORDER_STATUS_CONFLICT");
      const runtime = loadDemoRuntime(location);
      if (location === "delivery" && !runtime.delivery_enabled) throw apiError("DELIVERY_UNAVAILABLE");
      const categories = loadDemoCategories(location);
      const lookup = menuLookup(categories);
      const calculationItems = items.map(({ item_id, quantity }) => {
        const item = lookup.get(item_id);
        const currentQty = order.items
          .filter((entry) => entry.menu_item_id === item_id)
          .reduce((sum, entry) => sum + entry.quantity, 0);
        const minQuantity = item?.min_quantity || 1;
        if (!item || quantity <= 0 || currentQty + quantity > 99 || (currentQty === 0 && quantity < minQuantity)) {
          throw apiError("INVALID_QUANTITY");
        }
        return {
          item_id,
          title: item.title,
          unit_price_minor: item.price_minor,
          quantity,
          line_total_minor: item.price_minor * quantity,
          version: item.version,
        };
      });
      const subtotal = calculationItems.reduce((sum, item) => sum + item.line_total_minor, 0);
      const fee = runtime.delivery_free_from_minor && subtotal + order.subtotal_minor >= runtime.delivery_free_from_minor ? 0 : order.delivery_fee_minor;
      const calculation = {
        calculation_token: crypto.randomUUID(),
        items: calculationItems,
        fulfillment_type: order.fulfillment_type,
        subtotal_minor: subtotal,
        delivery_fee_minor: fee,
        total_minor: subtotal,
        currency: "RSD",
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        order_subtotal_minor: order.subtotal_minor + subtotal,
        order_total_minor: order.subtotal_minor + subtotal + fee,
      } satisfies Calculation;
      saveDemoCalculation(calculation);
      return calculation;
    },
    async contact() {
      return {
        verified: false,
      };
    },
    async createCashLocationChallenge(_token, input) {
      loadDemoCalculation(input.calculation_token);
      return demoVerifiedLocationChallenge();
    },
    async getCashLocationChallenge() {
      return demoVerifiedLocationChallenge();
    },
    async verifyCashLocationChallenge() {
      return demoVerifiedLocationChallenge();
    },
    async createOrder(_token, input, idempotencyKey) {
      const runtime = loadDemoRuntime(location);
      if (!runtime.accepting_orders) {
        throw apiError(runtime.reason === "manual_day_off" ? "MANUAL_DAY_OFF" : "RESTAURANT_CLOSED");
      }
      if (!input.terms_accepted || !input.terms_version.trim()) {
        throw apiError("TERMS_REQUIRED");
      }
      if (input.fulfillment_type !== "pickup" && !input.address.trim()) {
        throw apiError("INVALID_INPUT");
      }
      if (input.payment_method !== "crypto" && loadDemoSettings().cash_location_required && !input.cash_location_challenge_id) {
        throw apiError("CASH_LOCATION_REQUIRED");
      }
      const orders = loadDemoOrders();
      const existing = orders.find((order) => (order as DemoOrder).__key === idempotencyKey);
      if (existing) return stripDemo(existing);
      if (input.payment_method === "terminal" && !runtime.enabled_payments.includes("terminal")) throw apiError("TERMINAL_UNAVAILABLE");
      if (input.fulfillment_type === "delivery" && (location !== "delivery" || !runtime.delivery_enabled)) {
        throw apiError("DELIVERY_UNAVAILABLE");
      }
      if (input.fulfillment_type === "pickup" && location !== "podbara") throw apiError("PICKUP_UNAVAILABLE");
      if (input.fulfillment_type === "pickup" && demoReservationLocations().find((location) => location.code === (input.pickup_location_code || "podbara"))?.pickup_open === false) throw apiError("PICKUP_UNAVAILABLE");
      const decoded = loadDemoCalculation(input.calculation_token);
      const decodedFulfillmentType = decoded.fulfillment_type || "delivery";
      if (decodedFulfillmentType !== input.fulfillment_type) {
        throw apiError("CALCULATION_EXPIRED");
      }
      const profile = demoTelegramProfile();
      const order: DemoOrder = {
        id: crypto.randomUUID(),
        public_number: 100 + orders.length + 1,
        client_username: profile.username,
        client_first_name: profile.first_name,
        client_photo_url: profile.photo_url,
        fulfillment_type: input.fulfillment_type,
        menu_location_code: location,
        fulfillment_status: "NEW",
        payment_method: input.payment_method,
        payment_status: input.payment_method === "crypto" ? "PAID" : input.payment_method === "terminal" ? "TERMINAL_PENDING" : "CASH_PENDING",
        subtotal_minor: decoded.subtotal_minor,
        delivery_fee_minor: decoded.delivery_fee_minor,
        total_minor: decoded.total_minor,
        currency: "RSD",
        address: input.fulfillment_type === "pickup" ? "Самовывоз" : input.address,
        customer_comment: input.comment,
        locale: input.locale,
        version: 1,
        created_at: new Date().toISOString(),
        pickup_at: input.fulfillment_type === "pickup" ? input.pickup_at : undefined,
        pickup_location_code: input.fulfillment_type === "pickup" ? input.pickup_location_code || "podbara" : undefined,
        delivery_time_mode: input.delivery_time_mode,
        delivery_requested_at: input.delivery_requested_at,
        delivery_target_at: decoded.delivery_target_at,
        dispatch_address: input.fulfillment_type === "delivery" ? "Temerinska 44" : undefined,
        pickup_address: input.fulfillment_type === "pickup" ? demoReservationLocations().find((location) => location.code === (input.pickup_location_code || "podbara"))?.address : undefined,
        can_add_items: true,
        add_items_until: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        items: decoded.items.map((item) => ({
          menu_item_id: item.item_id,
          snapshot_title: item.title,
          unit_price_minor: item.unit_price_minor,
          quantity: item.quantity,
          line_total_minor: item.line_total_minor,
        })),
        __key: idempotencyKey,
      };
      saveDemoOrders([order, ...orders]);
      return stripDemo(order);
    },
    async addOrderItems(_token, orderId, input, idempotencyKey) {
      const orders = loadDemoOrders();
      const order = orders.find((entry) => entry.id === orderId);
      if (!order || order.fulfillment_status !== "NEW" || !["cash","terminal"].includes(order.payment_method) || order.latest_addition || order.version !== input.expected_version) {
        throw apiError("ORDER_STATUS_CONFLICT");
      }
      const existing = (order as DemoOrder & { __additionKey?: string }).__additionKey === idempotencyKey;
      if (existing) return stripDemo(order);
      const calculation = loadDemoCalculation(input.calculation_token);
      const additionId = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      order.items = [
        ...order.items,
        ...calculation.items.map((item) => ({
          menu_item_id: item.item_id,
          snapshot_title: item.title,
          unit_price_minor: item.unit_price_minor,
          quantity: item.quantity,
          line_total_minor: item.line_total_minor,
          addition_id: additionId,
          addition_revision: 1,
          addition_created_at: createdAt,
        })),
      ];
      order.subtotal_minor += calculation.subtotal_minor;
      order.delivery_fee_minor = calculation.delivery_fee_minor;
      order.total_minor = order.subtotal_minor + order.delivery_fee_minor;
      order.version += 1;
      order.latest_addition = {
        id: additionId,
        revision: 1,
        subtotal_minor: calculation.subtotal_minor,
        currency: "RSD",
        created_at: createdAt,
      };
      order.can_add_items = false;
      order.add_items_reason = "already_added";
      (order as DemoOrder & { __additionKey?: string }).__additionKey = idempotencyKey;
      saveDemoOrders(orders);
      return stripDemo(order);
    },
    async getOrder(_token, id) {
      const order = loadDemoOrders().find((entry) => entry.id === id);
      if (!order) throw apiError("FORBIDDEN");
      return stripDemo(order);
    },
    async listOrders(_token, filter = {}) {
      const limit = Math.min(Math.max(filter.limit || 20, 1), 50);
      const offset = Math.max(filter.offset || 0, 0);
      const orders = loadDemoOrders().map(stripDemo);
      return { orders: orders.slice(offset, offset + limit), limit, offset, has_more: orders.length > offset + limit };
    },
		async reservationLocations() {
			return { locations: demoReservationLocations() };
		},
		async reservationAvailability(_token, code, guests) {
			return demoReservationAvailability(guests, demoReservationLocations().find((location) => location.code === code)?.is_open ?? false);
		},
		async myReservation() {
			return { reservation: loadDemoReservation() };
		},
		async createReservation(_token, input) {
			if (loadDemoReservation()) throw apiError("ACTIVE_RESERVATION_EXISTS");
			const location = demoReservationLocations().find((item) => item.code === input.location_code);
			if (!location || !location.is_open || input.guests > location.max_guests) throw apiError("RESERVATION_UNAVAILABLE");
			const reservation: Reservation = {
				id: crypto.randomUUID(), public_number: 1, location_code: location.code, location_name: location.name, location_address: location.address,
				table_label: location.booking_mode === "tables" ? "Стол №1" : "", date: input.date,
				start_hour: input.start_hour, end_hour: Math.ceil((input.start_minute + location.duration_minutes) / 60), start_minute: input.start_minute,
				end_minute: input.start_minute + location.duration_minutes, manual: false, guests: input.guests,
				status: "CONFIRMED", locale: input.locale, version: 1, created_at: new Date().toISOString(),
			};
			localStorage.setItem(demoReservationKey, JSON.stringify(reservation));
			return reservation;
		},
		async cancelReservation(_token, id) {
			const reservation = loadDemoReservation();
			if (!reservation || reservation.id !== id) throw apiError("FORBIDDEN");
			const cancelled = { ...reservation, status: "CANCELLED" as const, version: reservation.version + 1, cancelled_at: new Date().toISOString() };
			localStorage.removeItem(demoReservationKey);
			return cancelled;
		},
  };
}

function demoTelegramProfile(): { telegram_user_id: number; username: string; first_name: string; photo_url: string } {
  const user = telegramUser();
  return {
    telegram_user_id: user?.id || 0,
    username: (user?.username || "").replace(/^@/, ""),
    first_name: user?.first_name || "Telegram user",
    photo_url: user?.photo_url || "",
  };
}

function demoVerifiedLocationChallenge(): CashLocationChallenge {
  return {
    id: crypto.randomUUID(),
    status: "VERIFIED",
    distance_meters: 1200,
    accuracy_meters: 25,
    expires_at: new Date(Date.now() + 3 * 60 * 1000).toISOString(),
    verified_at: new Date().toISOString(),
    dev_bypass: true,
  };
}

function unconfiguredApi(): Api {
  const fail = async () => {
    throw apiError("SERVER_UNAVAILABLE");
  };
  return {
    mode: "real",
    locations: fail,
    bootstrap: fail,
    authenticate: fail,
    runtime: fail,
    menu: fail,
    calculate: fail,
    deliverySlots: fail,
    pickupSlots: fail,
    calculateAddition: fail,
    contact: fail,
    createCashLocationChallenge: fail,
    getCashLocationChallenge: fail,
    verifyCashLocationChallenge: fail,
    createOrder: fail,
    addOrderItems: fail,
    getOrder: fail,
    listOrders: fail,
		reservationLocations: fail,
		reservationAvailability: fail,
		myReservation: fail,
		createReservation: fail,
		cancelReservation: fail,
		productEvents: fail,
  };
}

function loadDemoReservation(): Reservation | null {
	try {
		const raw = localStorage.getItem(demoReservationKey);
		if (!raw) return null;
		const reservation = JSON.parse(raw) as Reservation;
		if (reservation.status !== "CONFIRMED") return null;
		return reservation;
	} catch {
		return null;
	}
}

function demoReservationAvailability(guests: number, isOpen: boolean): ReservationAvailability {
	const days: ReservationAvailability["days"] = [];
	const now = new Date();
	for (let offset = 0; offset < 7; offset += 1) {
		const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
		const dateText = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
		const minutes = isOpen ? Array.from({ length: 33 }, (_, index) => 13 * 60 + index * 15).filter((minute) => offset > 0 || minute > now.getHours() * 60 + now.getMinutes()) : [];
		const hours = minutes.filter((minute) => minute % 60 === 0).map((minute) => minute / 60);
		days.push({ date: dateText, hours, minutes });
	}
	return { timezone: "Europe/Belgrade", guests, days };
}

async function get(url: string, token?: string, signal?: AbortSignal) {
  const cacheKey = `${token || "public"}\n${url}`;
  const cached = getCache.get(cacheKey);
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  if (cached?.etag) headers["If-None-Match"] = cached.etag;
  const response = await fetch(url, { headers, signal });
  return read(response, cacheKey);
}

async function post(url: string, body: unknown, token?: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return read(response);
}

async function read(response: Response, cacheKey?: string) {
  if (response.status === 304 && cacheKey) {
    const cached = getCache.get(cacheKey);
    if (cached) return cached.payload;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw apiError(payload?.error?.code || "SERVER_UNAVAILABLE", response.status, payload?.error);
  }
  const etag = response.headers.get("ETag");
  if (cacheKey && etag) {
    rememberGetCache(cacheKey, etag, payload);
  }
  return payload;
}

function rememberGetCache(cacheKey: string, etag: string, payload: unknown): void {
  if (getCache.has(cacheKey)) getCache.delete(cacheKey);
  getCache.set(cacheKey, { etag, payload });
  while (getCache.size > getCacheLimit) {
    const oldestKey = getCache.keys().next().value;
    if (!oldestKey) return;
    getCache.delete(oldestKey);
  }
}

function isMissingEndpoint(err: unknown): boolean {
  return typeof err === "object" && err !== null && "status" in err && (err as { status?: number }).status === 404;
}

function clean(filter: Record<string, string | number | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(filter)
      .filter(([, value]) => value !== undefined && value !== "")
      .map(([key, value]) => [key, String(value)]),
  );
}

function menuLookup(categories: Category[]) {
  return new Map(categories.flatMap((category) => category.items.map((item) => [item.id, item])));
}

function loadDemoRuntime(location: MenuLocationCode = "podbara"): Runtime {
  const settings = loadDemoSettings();
  if (location === "podbara") settings.schedule = loadDemoPodbaraSchedule();
  const delivery = location === "delivery" ? loadJSON("tk-admin-delivery-delivery", {enabled:false,fee_minor:500,free_from_minor:3000}) : undefined;
  const closed = localStorage.getItem("tk-admin-closed-" + location) === "true";
  const accepting = closed ? {ok:false,reason:"location_day_off",nextOpening:""} : demoAcceptingState(settings);
  const schedule = settings.schedule?.length === 7 ? settings.schedule : defaultSchedule();
  const today = schedule.find((day) => day.day_of_week === zonedNowParts(settings.timezone).dayOfWeek);
  return {
    ...demoRuntime,
    accepting_orders: accepting.ok,
    reason: accepting.reason,
    next_opening: accepting.nextOpening,
    order_open_time: today?.open_time ?? "",
    order_cutoff_time: today?.order_cutoff_time ?? "",
    day_off_banner: settings.day_off_banner,
    flat_delivery_fee_minor: delivery?.fee_minor ?? 0,
    delivery_minimum_order_minor: 0,
    delivery_free_from_minor: delivery?.free_from_minor ?? 0,
    delivery_enabled: delivery?.enabled ?? false,
    support_text: "@Tako_Lako_N",
    enabled_payments: [
      ...(settings.cash_enabled ? ["cash" as const] : []),
      ...(localStorage.getItem("tk-admin-terminal-" + location) === "true" ? ["terminal" as const] : []),
      ...(settings.crypto_enabled ? ["crypto" as const] : []),
    ],
    cash_location_required: settings.cash_location_required,
    cash_location_radius_meters: settings.cash_location_radius_meters,
    pickup_enabled: settings.pickup_enabled && demoReservationLocations().some(point=>point.code===location && point.pickup_open),
    pickup_address: delivery ? "" : "Temerinska 44",
    pickup_map_url: delivery ? "" : "https://maps.google.com/?q=Temerinska+44+Novi+Sad",
    pickup_min_lead_minutes: settings.pickup_min_lead_minutes,
    pickup_slot_minutes: settings.pickup_slot_minutes,
    pickup_last_time: (location === "podbara" && today?.close_time) || settings.pickup_last_time,
    delivery_timing_enabled: settings.delivery_timing_enabled,
    delivery_min_lead_minutes: settings.delivery_min_lead_minutes,
    delivery_slot_minutes: settings.delivery_slot_minutes,
    delivery_last_target_time: settings.delivery_last_target_time,
  };
}

function loadDemoSettings(): Settings {
  const settings = loadJSON<Settings>(demoSettingsKey, seedDemoSettings());
  const normalized: Settings = {
    ...settings,
    delivery_minimum_order_minor: 0,
    delivery_enabled: settings.delivery_enabled ?? false,
    cash_location_required: settings.cash_location_required ?? false,
    restaurant_latitude: settings.restaurant_latitude ?? 45.24197,
    restaurant_longitude: settings.restaurant_longitude ?? 19.808807,
    cash_location_radius_meters: settings.cash_location_radius_meters || 12000,
    cash_location_ttl_seconds: settings.cash_location_ttl_seconds || 180,
    cash_location_max_accuracy_meters: settings.cash_location_max_accuracy_meters || 200,
    pickup_enabled: settings.pickup_enabled ?? true,
    pickup_address: settings.pickup_address || "Temerinska 44",
    pickup_map_url: settings.pickup_map_url || "https://maps.google.com/?q=Temerinska+44%2C+Novi+Sad",
    pickup_instructions_ru: settings.pickup_instructions_ru || "Приходите к выбранному времени и назовите номер заказа.",
    pickup_instructions_sr: settings.pickup_instructions_sr || "Dođite u izabrano vreme i recite broj porudžbine.",
    pickup_instructions_en: settings.pickup_instructions_en || "Come at the selected time and tell us your order number.",
    pickup_min_lead_minutes: settings.pickup_min_lead_minutes || 40,
    pickup_slot_minutes: settings.pickup_slot_minutes || 15,
    pickup_max_orders_per_slot: settings.pickup_max_orders_per_slot || 3,
    pickup_last_time: settings.pickup_last_time || "22:00",
    delivery_timing_enabled: settings.delivery_timing_enabled ?? false,
    delivery_min_lead_minutes: settings.delivery_min_lead_minutes || 30,
    delivery_slot_minutes: settings.delivery_slot_minutes || 30,
    delivery_max_orders_per_slot: settings.delivery_max_orders_per_slot || 1,
    delivery_last_target_time: settings.delivery_last_target_time || "21:00",
  };
  if (
    normalized.delivery_minimum_order_minor !== settings.delivery_minimum_order_minor ||
    normalized.delivery_enabled !== settings.delivery_enabled ||
    normalized.cash_location_required !== settings.cash_location_required ||
    normalized.restaurant_latitude !== settings.restaurant_latitude ||
    normalized.restaurant_longitude !== settings.restaurant_longitude ||
    normalized.cash_location_radius_meters !== settings.cash_location_radius_meters ||
    normalized.cash_location_ttl_seconds !== settings.cash_location_ttl_seconds ||
    normalized.cash_location_max_accuracy_meters !== settings.cash_location_max_accuracy_meters
  ) {
    localStorage.setItem(demoSettingsKey, JSON.stringify(normalized));
  }
  return normalized;
}

function demoAcceptingState(settings: Settings): { ok: boolean; reason: string; nextOpening?: string } {
  const timezone = settings.timezone || "Europe/Belgrade";
  const schedule = settings.schedule?.length === 7 ? settings.schedule : defaultSchedule();
  if (settings.manual_day_off) {
    return { ok: false, reason: "manual_day_off", nextOpening: demoNextOpening(schedule, timezone) };
  }
  const now = zonedNowParts(timezone);
  const today = schedule.find((day) => day.day_of_week === now.dayOfWeek);
  if (!today || today.closed) {
    return { ok: false, reason: "weekly_day_off", nextOpening: demoNextOpening(schedule, timezone) };
  }
  const current = now.hour * 3600 + now.minute * 60 + now.second;
  const open = timeToSeconds(today.open_time);
  const cutoff = timeToSeconds(today.order_cutoff_time);
  if (current < open || current >= cutoff) {
    return { ok: false, reason: "schedule_closed", nextOpening: demoNextOpening(schedule, timezone) };
  }
  return { ok: true, reason: "open" };
}

function demoNextOpening(schedule: ScheduleDay[], timezone: string): string | undefined {
  const now = zonedNowParts(timezone);
  for (let offset = 0; offset < 8; offset += 1) {
    const candidateDate = new Date(Date.UTC(now.year, now.month - 1, now.day + offset));
    const dayOfWeek = candidateDate.getUTCDay();
    const day = schedule.find((entry) => entry.day_of_week === dayOfWeek);
    if (!day || day.closed) continue;
    const open = timeToSeconds(day.open_time);
    const candidateLocal = {
      year: candidateDate.getUTCFullYear(),
      month: candidateDate.getUTCMonth() + 1,
      day: candidateDate.getUTCDate(),
      hour: Math.floor(open / 3600),
      minute: Math.floor((open % 3600) / 60),
      second: 0,
    };
    const candidateInstant = zonedLocalToInstant(candidateLocal, timezone);
    if (candidateInstant.getTime() > Date.now()) return candidateInstant.toISOString();
  }
  return undefined;
}

function defaultSchedule(): ScheduleDay[] {
  return [0, 1, 2, 3, 4, 5, 6].map((day) => ({
    day_of_week: day,
    closed: false,
    open_time: "10:00",
    order_cutoff_time: "21:00",
    close_time: "22:00",
    version: 1,
  }));
}

function seedDemoSettings(): Settings {
  return {
    timezone: "Europe/Belgrade",
    currency: "RSD",
    manual_day_off: false,
    day_off_banner: "ВЫХОДНОЙ",
    flat_delivery_fee_minor: 0,
    delivery_minimum_order_minor: 0,
    delivery_enabled: false,
    support_text: "@Tako_Lako_N",
    support_phone: "",
    terms_url: "",
    max_item_quantity: 99,
    max_comment_length: 300,
    cash_enabled: true,
    card_enabled: false,
    crypto_enabled: false,
    cash_location_required: false,
    restaurant_latitude: 45.24197,
    restaurant_longitude: 19.808807,
    cash_location_radius_meters: 12000,
    cash_location_ttl_seconds: 180,
    cash_location_max_accuracy_meters: 200,
    pickup_enabled: true,
    pickup_address: "Temerinska 44",
    pickup_map_url: "https://maps.google.com/?q=Temerinska+44%2C+Novi+Sad",
    pickup_instructions_ru: "Приходите к выбранному времени и назовите номер заказа.",
    pickup_instructions_sr: "Dođite u izabrano vreme i recite broj porudžbine.",
    pickup_instructions_en: "Come at the selected time and tell us your order number.",
    pickup_min_lead_minutes: 40,
    pickup_slot_minutes: 15,
    pickup_max_orders_per_slot: 3,
    pickup_last_time: "22:00",
    delivery_timing_enabled: true,
    delivery_min_lead_minutes: 30,
    delivery_slot_minutes: 30,
    delivery_max_orders_per_slot: 1,
    delivery_last_target_time: "21:00",
    version: 1,
    schedule: defaultSchedule(),
  };
}

function zonedNowParts(timezone: string): { year: number; month: number; day: number; dayOfWeek: number; hour: number; minute: number; second: number } {
  const parts = zonedParts(new Date(), timezone);
  const dayOfWeek = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  return { ...parts, dayOfWeek };
}

function zonedParts(value: Date, timezone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(value);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value || 0);
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour"),
    minute: pick("minute"),
    second: pick("second"),
  };
}

function zonedLocalToInstant(value: { year: number; month: number; day: number; hour: number; minute: number; second: number }, timezone: string): Date {
  const utcGuess = new Date(Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute, value.second));
  const actual = zonedParts(utcGuess, timezone);
  const wantedAsUTC = Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute, value.second);
  const actualAsUTC = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
  return new Date(utcGuess.getTime() + wantedAsUTC - actualAsUTC);
}

function timeToSeconds(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return (Number.isFinite(hours) ? hours : 0) * 3600 + (Number.isFinite(minutes) ? minutes : 0) * 60;
}

function loadDemoCategories(location: MenuLocationCode): Category[] {
  const menu = loadJSON<{ categories: AdminCategory[]; items: AdminMenuItem[] } | null>(demoMenuKey, null);
  if (!menu) return location === "podbara" ? demoCategories : location === "delivery" ?
    demoCategories.map(c => ({...c, id:"delivery-" + c.id,items:c.items.map(i => ({...i,id:"delivery-" + i.id}))})) : [];
  const items = menu.items.map(normalizeDemoMenuItem);
  return menu.categories
    .filter((category) => category.visible && !category.archived && (category.location_code || "podbara") === location)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((category) => ({
      id: category.id,
      title: category.title_ru,
      sort_order: category.sort_order,
      items: items
        .filter((item) => item.category_id === category.id && item.visible && !item.archived)
        .sort((a, b) => Number(b.discount_percent > 0) - Number(a.discount_percent > 0) || a.sort_order - b.sort_order)
        .map((item) => ({
          id: item.id,
          category_id: item.category_id,
          title: item.title_ru,
          description: item.description_ru,
          price_minor: item.discounted_price_minor,
          original_price_minor: item.price_minor,
          discount_percent: item.discount_percent,
          currency: item.currency,
          photo_path: item.photo_path,
          weight_text: item.weight_text,
          min_quantity: item.min_quantity,
          allergen_text: item.allergen_text_ru,
          sort_order: item.sort_order,
          version: item.version,
        })),
    }));
}

function normalizeDemoMenuItem(item: AdminMenuItem): AdminMenuItem {
  const discountPercent = Math.max(0, Math.min(99, Math.round(item.discount_percent || 0)));
  return {
    ...item,
    discount_percent: discountPercent,
    discounted_price_minor: Math.round(item.price_minor * (100 - discountPercent) / 100),
    min_quantity: Math.max(1, item.min_quantity || 1),
  };
}

function loadJSON<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || "") as T;
  } catch {
    return fallback;
  }
}

interface DemoOrder extends Order {
  __key: string;
  __additionKey?: string;
}

function loadDemoOrders(): DemoOrder[] {
  try {
    return JSON.parse(localStorage.getItem(demoOrdersKey) || "[]");
  } catch {
    return [];
  }
}

function saveDemoOrders(orders: DemoOrder[]): void {
  localStorage.setItem(demoOrdersKey, JSON.stringify(orders));
}

function stripDemo(order: DemoOrder): Order {
  const { __key, __additionKey, ...clean } = order;
  void __key;
  void __additionKey;
  return clean;
}

function loadDemoCalculations(): Record<string, Calculation> {
  try {
    return JSON.parse(localStorage.getItem(demoCalculationsKey) || "{}");
  } catch {
    return {};
  }
}

function saveDemoCalculation(calculation: Calculation): void {
  const calculations = loadDemoCalculations();
  calculations[calculation.calculation_token] = calculation;
  localStorage.setItem(demoCalculationsKey, JSON.stringify(calculations));
}

function loadDemoCalculation(token: string): Calculation {
  const calculation = loadDemoCalculations()[token];
  if (!calculation || new Date(calculation.expires_at).getTime() < Date.now()) {
    throw apiError("CALCULATION_EXPIRED");
  }
  return calculation;
}

function apiError(code: string, status?: number, details?: Record<string, unknown>) {
  return Object.assign(new Error(code), { code, status, details });
}
