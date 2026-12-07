import type { FulfillmentType, MenuItem, Order, OrderSummary, OrderSummaryPage, PaymentMethod, Reservation, ReservationAvailability, ReservationLocation, RestaurantLocation, Role, Runtime } from "@tk-delivery/api-client/generated";
import { createSingleFlightAuthRetry, isAuthErrorLike } from "@tk-delivery/api-client/auth-retry";
import { installPerformanceBeacon } from "@tk-delivery/api-client/performance";
import { startVisiblePolling } from "@tk-delivery/api-client/polling";
import { isComboCategory, reservationLocationName } from "@tk-delivery/api-client/reservation-locations";
import { isOwnerTelegramId, roleLinks } from "@tk-delivery/api-client/role-switch";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createApi } from "./api";
import { cityLocationCopy, cityLocationFailure, cityLocationHelpCopy, requestCityLocation, type CityLocationFailure } from "./city-location";
import { CityLocationHelp } from "./CityLocationHelp";
import { clientCopy, localizedWeightText } from "./client-copy";
import { orderStatusText } from "./fixtures";
import { t } from "./i18n";
import { Icon } from "./Icon";
import { LocationEntry, locationCopy, locationMapURL, useLocationDirectory } from "./LocationEntry";
import { termsVersion } from "./legal-version";
import { money } from "./money";
import { currentRoute, navigate, replaceRoute, routeFromStartParam, routeToHash } from "./route";
import { installProductAnalytics } from "./product-analytics";
import {
  clearCart,
  clearCheckoutProgress,
  checkoutCartSignature,
  loadCart,
  loadCachedPublicData,
  loadCheckoutDraft,
  loadCheckoutProgress,
  loadLocale,
  normalizeMenuCategories,
  pendingAdditionIdempotencyKey,
  pendingIdempotencyKey,
  resetPendingAdditionIdempotencyKey,
  resetPendingIdempotencyKey,
  saveCart,
  saveCachedPublicData,
  saveCheckoutDraft,
  saveCheckoutProgress,
  saveLocale,
  upsertCartLine,
} from "./storage";
import {
  haptic,
  initialLocale,
  miniAppStartParam,
  openTelegramLink,
  rawInitData,
  telegram,
  syncBackButton,
} from "./telegram";
import type { Api, AppData, Calculation, CashLocationChallenge, CartLine, CartState, CheckoutDraft, Locale, PickupSlots, Route, Session, VerifiedContact } from "./types";
import type { DeliverySlots } from "@tk-delivery/api-client/generated";

const clientBotMiniAppURL = "https://t.me/TakoLako_main_bot?startapp";
const devSandbox = import.meta.env.VITE_DEV_SANDBOX === "true";
const developerTelegramURL = "https://t.me/eqwertyry";

const borjomiMenuItemID = "e487229d-84ed-4bdf-94ad-e6e51f6ec382";
const recommendedMenuItemIDs = new Set(["44444444-4444-4444-4444-444444444013"]);
const Terms = lazy(() => import("./legal").then((module) => ({ default: module.Terms })));
const Returns = lazy(() => import("./legal").then((module) => ({ default: module.Returns })));
const Privacy = lazy(() => import("./legal").then((module) => ({ default: module.Privacy })));
type ConfirmDialogState = {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  resolve(confirmed: boolean): void;
};

function isPublicInformationRoute(route: Route): boolean {
  return route.name === "terms" || route.name === "returns" || route.name === "privacy" || route.name === "support";
}

export function App() {
  const [entryRoute, setEntryRoute] = useState<Route>(initialClientRoute);
  const [locationCode, setLocation] = useState<RestaurantLocation["code"] | null>(null);
  const [publicLocale, setPublicLocale] = useState(() => loadLocale(initialLocale()));
  const portal = isPortalPath() && !rawInitData();
  const publicRoute = isPublicInformationRoute(entryRoute);
  const locations = useLocationDirectory(Boolean(locationCode) || (!portal && !publicRoute));
  const location = locations.find(({ code }) => code === locationCode);

  useEffect(() => {
    const onHash = () => setEntryRoute(currentRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const linkedOrderID = entryRoute.name === "order" || entryRoute.name === "add" ? entryRoute.id : "";
  const [resolvedLink, setResolvedLink] = useState("");
  const resolving = Boolean(linkedOrderID && !location && rawInitData() && resolvedLink !== linkedOrderID);
  useEffect(() => {
    if (!linkedOrderID || !rawInitData()) return;
    const controller = new AbortController();
    const api = createApi();
    api.authenticate(publicLocale).then(({ token }) => api.getOrder(token, linkedOrderID, controller.signal))
      .then((order) => {
        if (!controller.signal.aborted) setLocation(order.menu_location_code || "telep");
      }).catch(() => undefined).finally(() => {
        if (!controller.signal.aborted) setResolvedLink(linkedOrderID);
      });
    return () => controller.abort();
  }, [linkedOrderID, publicLocale]);

  if (portal && !publicRoute) {
    return <PortalLanding locale={loadLocale(initialLocale())} />;
  }
  if (isPublicInformationRoute(entryRoute) && !location) {
    return <Shell locale={publicLocale} route={entryRoute} onLocale={(locale) => { saveLocale(locale); setPublicLocale(locale); }} cartQuantity={0} header={clientCopy(publicLocale).brand}>
      <PublicInformation route={entryRoute} locale={publicLocale} support="@Tako_Lako_N" />
    </Shell>;
  }
  if (resolving) return <p role="status">{clientCopy(publicLocale).loading}</p>;
  if (!location) return <LocationEntry locations={locations} onSelect={setLocation} />;
  return <ClientMiniApp key={location.code} location={location} onChangeLocation={() => setLocation(null)} />;
}

function ClientMiniApp({ location, onChangeLocation }: { location: RestaurantLocation; onChangeLocation(): void }) {
  const api = useMemo(() => createApi(location.code), [location.code]);
  const [route, setRoute] = useState<Route>(initialClientRoute);
  const [locale, setLocale] = useState<Locale>(() => loadLocale(initialLocale()));
  const [dayOffMenuVisible, setDayOffMenuVisible] = useState(false);
  const [cart, setCart] = useState<CartState>(() => loadCart(location.code));
  const [additionCart, setAdditionCart] = useState<CartState>({ version: 1, lines: {} });
  const [draft, setDraft] = useState<CheckoutDraft>(() => {
    const stored = loadCheckoutDraft();
    return { ...stored, pickupLocationCode: location.code, pickupAt: stored.pickupLocationCode === location.code ? stored.pickupAt : "", deliveryTimeMode: "ASAP", deliveryRequestedAt: "" };
  });
  const [data, setData] = useState<AppData>(() => {
    const cached = loadCachedPublicData(locale, location.code);
    return { session: null, runtime: null, categories: cached?.categories || [], orders: [] };
  });
  const [ordersPage, setOrdersPage] = useState<Pick<OrderSummaryPage, "limit" | "offset" | "has_more">>({ limit: 20, offset: 0, has_more: false });
  const [calculation, setCalculation] = useState<Calculation | null>(null);
  const [additionCalculation, setAdditionCalculation] = useState<Calculation | null>(null);
  const [verifiedContact, setVerifiedContact] = useState<VerifiedContact | null>(null);
  const [cashLocation, setCashLocation] = useState<CashLocationChallenge | null>(null);
  const [fulfillmentType, setFulfillmentType] = useState<FulfillmentType>(() => draft.fulfillmentType || "delivery");
  const [pickupSlots, setPickupSlots] = useState<PickupSlots | null>(null);
  const [deliverySlots, setDeliverySlots] = useState<DeliverySlots | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<Extract<PaymentMethod, "cash" | "crypto">>("cash");
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationFallback, setLocationFallback] = useState<CityLocationFailure | null>(null);
  const [locationBotRequested, setLocationBotRequested] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [restoredCheckoutSignature, setRestoredCheckoutSignature] = useState("");
  const [loading, setLoading] = useState(!data.runtime);
  const [submitting, setSubmitting] = useState(false);
  const [additionSubmitting, setAdditionSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
	const [reservation, setReservation] = useState<Reservation | null>(null);
	const [reservationLocations, setReservationLocations] = useState<ReservationLocation[]>([]);
	const [reservationLocation, setReservationLocation] = useState("");
	const [reservationAvailability, setReservationAvailability] = useState<ReservationAvailability | null>(null);
	const [reservationGuests, setReservationGuests] = useState(2);
	const [reservationDay, setReservationDay] = useState("");
	const [selectedReservation, setSelectedReservation] = useState<{ date: string; minute: number } | null>(null);
	const [reservationLoading, setReservationLoading] = useState(false);
	const [reservationSubmitting, setReservationSubmitting] = useState(false);
  const [reservationIdempotencyKey, setReservationIdempotencyKey] = useState("");
  const ui = clientCopy(locale);

  const token = data.session?.token || "";
  const items = useMemo(() => data.categories.flatMap((category) => category.items), [data.categories]);
  const itemLookup = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const cartLines = useMemo(() => Object.values(cart.lines), [cart.lines]);
  const additionLines = useMemo(() => Object.values(additionCart.lines), [additionCart.lines]);
  const availableCartLines = useMemo(() => cartLines.filter((line) => itemLookup.has(line.itemId)), [cartLines, itemLookup]);
  const availableAdditionLines = useMemo(() => additionLines.filter((line) => itemLookup.has(line.itemId)), [additionLines, itemLookup]);
  const checkoutCartKey = useMemo(() => checkoutCartSignature(availableCartLines), [availableCartLines]);
  const checkoutSignature = useMemo(() => checkoutCartKey ? `${fulfillmentType}:${draft.pickupLocationCode}:${draft.pickupAt}:${draft.deliveryTimeMode}:${draft.deliveryRequestedAt}:${checkoutCartKey}` : "", [checkoutCartKey, draft.pickupLocationCode, draft.pickupAt, draft.deliveryRequestedAt, draft.deliveryTimeMode, fulfillmentType]);
  const additionSignature = useMemo(() => checkoutCartSignature(availableAdditionLines), [availableAdditionLines]);
  const cartQuantity = availableCartLines.reduce((sum, line) => sum + line.quantity, 0);
  const additionQuantity = availableAdditionLines.reduce((sum, line) => sum + line.quantity, 0);
  const subtotal = availableCartLines.reduce((sum, line) => sum + line.quantity * line.unitPriceMinor, 0);
  const additionSubtotal = availableAdditionLines.reduce((sum, line) => sum + line.quantity * line.unitPriceMinor, 0);
  const total = subtotal;
  const checkoutOpen = Boolean(data.runtime?.accepting_orders);
  const activeOrder = data.orders.find((order) => !isTerminalOrderStatus(order.fulfillment_status));
  const allowConcurrentDevOrders = devSandbox && data.session?.telegram_user_id === 1048084234;
  const locationDayOff = isLocationDayOff(data.runtime);
  const dayOffBlocked = isDayOffRuntime(data.runtime) && !dayOffMenuVisible && (locationDayOff
    ? ["menu", "cart", "checkout"].includes(route.name)
    : !isOwnerTelegramId(data.session?.telegram_user_id));
  const paymentMethods = useMemo(() => checkoutPaymentMethods(data.runtime?.enabled_payments || []), [data.runtime?.enabled_payments]);
  const cashLocationRequired = data.runtime?.cash_location_required ?? true;
  const deliveryEnabled = data.runtime?.delivery_enabled === true;
  const persistentCityEnabled = verifiedContact?.city_verification_enabled === true;
  const savedCityVerified = persistentCityEnabled && Boolean(verifiedContact?.city_verified_at);
  const deliveryTimingEnabled = data.runtime?.delivery_timing_enabled === true;
  const routedOrder = route.name === "order"
    ? data.orders.find((order) => order.id === route.id)
    : route.name === "add"
      ? data.orders.find((order) => order.id === route.id)
    : undefined;
  const routedOrderId = route.name === "order" || route.name === "add" ? route.id : "";
  const routeOrderTerminal = routedOrder
    ? isFullOrder(routedOrder) && isTerminalOrderStatus(routedOrder.fulfillment_status)
    : false;
  const publicInformationRoute = isPublicInformationRoute(route);

  useEffect(() => installPerformanceBeacon("client", () => currentRoute().name), []);

	useEffect(() => {
		if (!token) return;
		return installProductAnalytics({
			screen: () => currentRoute().name,
			send: (events) => api.productEvents(token, events),
		});
	}, [token]);

  const applySession = useCallback((session: Session) => {
    setData((current) => ({ ...current, session }));
    return session.token;
  }, []);

  const authRetry = useMemo(() => createSingleFlightAuthRetry({
    authenticate: () => api.authenticate(locale).then(applySession),
    isAuthError: isAuthErrorLike,
  }), [api, applySession, locale]);

  const withAuth = useCallback(<T,>(action: (authToken: string) => Promise<T>, authToken = token): Promise<T> => {
    return authRetry.withAuth(action, authToken);
  }, [authRetry, token]);

  const bootstrap = useCallback(async () => {
    setError("");
    const response = await api.bootstrap(locale);
    const categories = normalizeMenuCategories(response.categories);
    saveCachedPublicData(locale, response.menu_revision ?? 0, categories, location.code);
    setData({
      session: response.session || null,
      runtime: response.runtime,
      categories,
      orders: response.orders || [],
    });
    setVerifiedContact(response.contact || { verified: false });
    return response.session || null;
  }, [api, locale, location.code]);

  useEffect(() => {
    if (publicInformationRoute) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    bootstrap()
      .catch((err) => alive && setError(errorText(err, locale)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [bootstrap, publicInformationRoute]);

  useEffect(() => {
    if (publicInformationRoute) return;
    return startVisiblePolling(async (signal) => {
      const runtime = await api.runtime(signal);
      setData((current) => sameRuntime(current.runtime, runtime) ? current : { ...current, runtime });
    }, 10000);
  }, [publicInformationRoute]);

  useEffect(() => {
    const onHash = () => setRoute(currentRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => syncBackButton(route, () => {
    if (route.name === "booking" && !window.location.hash) {
      navigate({ name: "menu" });
      return;
    }
    window.history.back();
  }), [route]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [route]);

  useEffect(() => {
    if (!token || savedCityVerified || cashLocation?.status !== "PENDING" || !calculation?.calculation_token) return;
    return startVisiblePolling(async (signal) => {
      if (signal.aborted) return;
      // Telegram can recreate the Mini App while the user shares a location in
      // the bot. Resolve the user's latest active challenge instead of polling
      // only the id held by the previous WebView.
      const next = await withAuth((authToken) => persistentCityEnabled
        ? api.getCashLocationChallenge(authToken, cashLocation.id, signal)
        : api.createCashLocationChallenge(authToken, {
        calculation_token: calculation.calculation_token,
        send_prompt: false,
      }), token);
      setCashLocation(next);
      if (persistentCityEnabled && next.status === "VERIFIED") {
        const contact = await withAuth((authToken) => api.contact(authToken), token);
        if (!signal.aborted) setVerifiedContact(contact);
      }
    }, 2000, true);
  }, [token, cashLocation?.id, cashLocation?.status, calculation?.calculation_token, withAuth, persistentCityEnabled, savedCityVerified]);

  useEffect(() => {
    if (!token || !persistentCityEnabled || savedCityVerified || cashLocation?.status !== "VERIFIED") return;
    // Retry account refresh if the first response was lost after a successful check.
    return startVisiblePolling(async (signal) => {
      const contact = await withAuth((authToken) => api.contact(authToken), token);
      if (!signal.aborted) setVerifiedContact(contact);
    }, 2000, true);
  }, [token, persistentCityEnabled, savedCityVerified, cashLocation?.status, withAuth]);

  useEffect(() => {
    document.body.classList.toggle("has-day-off-overlay", dayOffBlocked);
    return () => document.body.classList.remove("has-day-off-overlay");
  }, [dayOffBlocked]);

  useEffect(() => {
    if (!isDayOffRuntime(data.runtime)) setDayOffMenuVisible(false);
  }, [data.runtime]);

  useEffect(() => {
    if (route.name !== "checkout" || deliveryEnabled || !data.runtime?.pickup_enabled || fulfillmentType !== "delivery") return;
    const nextDraft = { ...draft, fulfillmentType: "pickup" as const, deliveryTimeMode: "ASAP" as const, deliveryRequestedAt: "" };
    setFulfillmentType("pickup");
    setDraft(nextDraft);
    saveCheckoutDraft(nextDraft);
    setCalculation(null);
    setCashLocation(null);
    clearCheckoutProgress();
  }, [deliveryEnabled, data.runtime?.pickup_enabled, draft, fulfillmentType, route.name]);

  useEffect(() => {
    if (!paymentMethods.includes(paymentMethod)) setPaymentMethod(paymentMethods[0] || "cash");
  }, [paymentMethod, paymentMethods]);

  useEffect(() => {
    if (!token || route.name !== "checkout" || fulfillmentType !== "pickup") return;
    let alive = true;
    withAuth((authToken) => api.pickupSlots(authToken), token)
      .then((slots) => {
        if (!alive) return;
        setPickupSlots(slots);
        if (draft.pickupAt && !slots.slots.some((slot) => slot.pickup_at === draft.pickupAt)) updateDraft({ pickupAt: "" });
      })
      .catch((err) => alive && setError(errorText(err, locale)));
    return () => { alive = false; };
  }, [token, route.name, fulfillmentType, locale, withAuth]);

  useEffect(() => {
    if (!token || route.name !== "checkout" || fulfillmentType !== "pickup") return;
    return startVisiblePolling(async (signal) => {
      try {
        const result = await withAuth((authToken) => api.reservationLocations(authToken, signal), token);
        if (!signal.aborted) setReservationLocations(result.locations.filter((location) => location.code === "telep" || location.code === "podbara"));
      } catch (err) { if (!signal.aborted) setError(errorText(err, locale)); }
    }, 10000, true);
  }, [token, route.name, fulfillmentType, locale, withAuth]);

  useEffect(() => {
    if (!token || route.name !== "checkout" || fulfillmentType !== "delivery" || !deliveryEnabled || !deliveryTimingEnabled) {
      setDeliverySlots(null);
      return;
    }
    let alive = true;
    withAuth((authToken) => api.deliverySlots(authToken), token)
      .then((slots) => {
        if (!alive) return;
        setDeliverySlots(slots);
      })
      .catch((err) => alive && setError(errorText(err, locale)));
    return () => { alive = false; };
  }, [token, route.name, fulfillmentType, locale, withAuth, deliveryEnabled, deliveryTimingEnabled]);

  useEffect(() => {
    if (!token || !checkoutSignature || restoredCheckoutSignature === checkoutSignature) return;
    const progress = loadCheckoutProgress(checkoutSignature);
    setRestoredCheckoutSignature(checkoutSignature);
    if (!progress) return;
    setCalculation(progress.calculation);
    if (!progress.cashLocation) return;
    setCashLocation(progress.cashLocation);
    const challengeId = progress.cashLocation.id;
    withAuth((authToken) => api.getCashLocationChallenge(authToken, challengeId), token)
      .then((next) => {
        if (next.status === "EXPIRED" || next.status === "USED") {
          setCashLocation(null);
          saveCheckoutProgress(checkoutSignature, progress.calculation, null);
          return;
        }
        setCashLocation(next);
      })
      .catch(() => undefined);
  }, [token, checkoutSignature, restoredCheckoutSignature, withAuth]);

  useEffect(() => {
    if (!checkoutSignature || restoredCheckoutSignature !== checkoutSignature) return;
    saveCheckoutProgress(checkoutSignature, calculation, cashLocation);
  }, [checkoutSignature, restoredCheckoutSignature, calculation, cashLocation]);

  useEffect(() => {
    if (
      !token || route.name !== "checkout" || paymentMethod !== "cash" || !cashLocationRequired ||
      !calculation || cashLocation || persistentCityEnabled
    ) return;
    let stopped = false;
    withAuth((authToken) => api.createCashLocationChallenge(authToken, {
      calculation_token: calculation.calculation_token,
      send_prompt: false,
    }), token)
      .then((challenge) => {
        if (!stopped) setCashLocation(challenge);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [token, route.name, paymentMethod, cashLocationRequired, calculation?.calculation_token, cashLocation, withAuth, persistentCityEnabled]);

  useEffect(() => {
    if (!token || route.name !== "checkout" || verifiedContact?.verified) return;
    let stopped = false;
    withAuth((authToken) => api.contact(authToken), token)
      .then((contact) => {
        if (!stopped) setVerifiedContact(contact);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [route.name, token, verifiedContact?.verified, withAuth]);

  useEffect(() => {
    if (!token || route.name !== "orders") return;
    let stopped = false;
    withAuth((authToken) => api.listOrders(authToken, { limit: 20, offset: 0 }), token)
      .then((response) => {
        if (stopped) return;
        setData((current) => ({ ...current, orders: response.orders }));
        setOrdersPage(orderPageMeta(response));
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [route.name, token, withAuth]);

	useEffect(() => {
		if (!token || route.name !== "booking" || reservationSubmitting) return;
		setReservationLoading(true);
		return startVisiblePolling(async (signal) => {
			try {
				const [mine, locations, availabilityResult] = await Promise.all([
					withAuth((authToken) => api.myReservation(authToken, signal), token),
					withAuth((authToken) => api.reservationLocations(authToken, signal), token),
					reservationLocation
						? withAuth((authToken) => api.reservationAvailability(authToken, reservationLocation, reservationGuests, signal), token)
							.then((value) => ({ value, error: null }), (error: unknown) => ({ value: null, error }))
						: Promise.resolve({ value: null, error: null }),
				]);
				if (signal.aborted) return;
				setReservation(mine.reservation);
				setReservationLocations(locations.locations);
				const currentLocation = locations.locations.find((location) => location.code === reservationLocation);
				if (currentLocation && reservationGuests > currentLocation.max_guests) {
					setReservationGuests(currentLocation.max_guests);
					setReservationAvailability(null);
					setReservationDay("");
					setSelectedReservation(null);
					setReservationIdempotencyKey("");
					setError("");
					return;
				}
				if (availabilityResult.error) throw availabilityResult.error;
				const availability = availabilityResult.value;
				setReservationAvailability(availability);
				if (availability) {
					setReservationDay((current) => availability.days.some((day) => day.date === current && day.minutes.length) ? current : availability.days.find((day) => day.minutes.length)?.date || "");
					setSelectedReservation((current) => current && availability.days.some((day) => day.date === current.date && day.minutes.includes(current.minute)) ? current : null);
				}
			} catch (err) {
				if (!signal.aborted) setError(errorText(err, locale));
			} finally {
				if (!signal.aborted) setReservationLoading(false);
			}
		}, 10000, true);
	}, [route.name, token, reservationLocation, reservationGuests, reservationSubmitting, locale, withAuth]);

  useEffect(() => {
    if (!(route.name === "order" || route.name === "add") || !token || routeOrderTerminal) return;
    return startVisiblePolling(async (signal) => {
      try {
        const order = await withAuth((authToken) => api.getOrder(authToken, route.id, signal), token);
        mergeOrder(order);
      } catch {
        if (signal.aborted) return;
        setError(ui.statusUpdateFailed);
      }
    }, 10000, true);
  }, [route, token, routeOrderTerminal, withAuth]);

  useEffect(() => {
    if (!token || !activeOrder || route.name === "order" || route.name === "add") return;
    return startVisiblePolling(async (signal) => {
      try {
        const order = await withAuth((authToken) => api.getOrder(authToken, activeOrder.id, signal), token);
        mergeOrder(order);
      } catch {
        if (signal.aborted) return;
      }
    }, 10000, true);
  }, [token, activeOrder?.id, activeOrder?.version, route.name, withAuth]);

  useEffect(() => {
    setAdditionCalculation(null);
    setAdditionCart({ version: 1, lines: {} });
  }, [routedOrderId]);

  function updateLocale(next: Locale) {
    setLocale(next);
    saveLocale(next);
    const cached = loadCachedPublicData(next, location.code);
    setData((current) => ({
      ...current,
      session: null,
      runtime: null,
      categories: cached?.categories || [],
      orders: [],
    }));
  }

  function setLine(item: MenuItem, quantity: number) {
    const minQuantity = itemMinQuantity(item);
    const nextQuantity = quantity <= 0 ? 0 : Math.max(minQuantity, Math.min(99, quantity));
    const line: CartLine = {
      itemId: item.id,
      title: item.title,
      unitPriceMinor: item.price_minor,
      quantity: nextQuantity,
      menuVersion: item.version,
      updatedAt: new Date().toISOString(),
    };
    const next = upsertCartLine(cart, line);
    setCart(next);
    saveCart(next, location.code);
    setCalculation(null);
    setCashLocation(null);
    clearCheckoutProgress();
    haptic();
  }

  function setAdditionLine(item: MenuItem, quantity: number) {
    const nextQuantity = quantity <= 0 ? 0 : Math.max(1, Math.min(99, quantity));
    const line: CartLine = {
      itemId: item.id,
      title: item.title,
      unitPriceMinor: item.price_minor,
      quantity: nextQuantity,
      menuVersion: item.version,
      updatedAt: new Date().toISOString(),
    };
    setAdditionCart((current) => upsertCartLine(current, line));
    setAdditionCalculation(null);
    haptic();
  }

  function removeCartLine(itemId: string) {
    const nextLines = { ...cart.lines };
    delete nextLines[itemId];
    const next = { version: 1, lines: nextLines } satisfies CartState;
    setCart(next);
    saveCart(next, location.code);
    setCalculation(null);
    setCashLocation(null);
    clearCheckoutProgress();
    haptic();
  }

  useEffect(() => {
    if (itemLookup.size === 0) return;
    let changed = false;
    let hasUnavailableLine = false;
    const nextLines = { ...cart.lines };
    for (const line of Object.values(nextLines)) {
      const item = itemLookup.get(line.itemId);
      if (!item) {
        hasUnavailableLine = true;
        continue;
      }
      const minQuantity = itemMinQuantity(item);
      const quantity = line.quantity > 0 && line.quantity < minQuantity ? minQuantity : line.quantity;
      if (quantity !== line.quantity || line.title !== item.title || line.unitPriceMinor !== item.price_minor || line.menuVersion !== item.version) {
        nextLines[line.itemId] = {
          ...line,
          title: item.title,
          unitPriceMinor: item.price_minor,
          quantity,
          menuVersion: item.version,
          updatedAt: new Date().toISOString(),
        };
        changed = true;
      }
    }
    if (hasUnavailableLine) {
      setCalculation(null);
      setCashLocation(null);
      clearCheckoutProgress();
    }
    if (!changed) return;
    const next = { version: 1, lines: nextLines } satisfies CartState;
    setCart(next);
    saveCart(next, location.code);
    setCalculation(null);
    setCashLocation(null);
    clearCheckoutProgress();
  }, [cart.lines, itemLookup]);

  function updateDraft(patch: Partial<CheckoutDraft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    saveCheckoutDraft(next);
    if (next.deliveryTimeMode !== draft.deliveryTimeMode || next.deliveryRequestedAt !== draft.deliveryRequestedAt) {
      setCalculation(null);
      setCashLocation(null);
      clearCheckoutProgress();
    }
  }

  function updateFulfillmentType(next: FulfillmentType) {
    setFulfillmentType(next);
    updateDraft({ fulfillmentType: next, pickupAt: next === "pickup" ? draft.pickupAt : "", deliveryTimeMode: "ASAP", deliveryRequestedAt: "" });
    setCalculation(null);
    setCashLocation(null);
    clearCheckoutProgress();
  }

  async function calculate() {
    if (!token || availableCartLines.length === 0) return null;
    const result = await withAuth(
      (authToken) => api.calculate(
        authToken,
        availableCartLines.map((line) => ({ item_id: line.itemId, quantity: line.quantity })),
        fulfillmentType,
        fulfillmentType === "delivery" && deliveryTimingEnabled ? {
          delivery_time_mode: "ASAP",
        } : undefined,
      ),
      token,
    );
    setCalculation(result);
    setCashLocation(null);
    return result;
  }

  async function calculateAddition(orderId: string) {
    if (!token || availableAdditionLines.length === 0) return null;
    const result = await withAuth(
      (authToken) => api.calculateAddition(
        authToken,
        orderId,
        availableAdditionLines.map((line) => ({ item_id: line.itemId, quantity: line.quantity })),
      ),
      token,
    );
    setAdditionCalculation(result);
    return result;
  }

  async function confirmCashLocation(throughBot = false) {
    if (!token || locationLoading || savedCityVerified) return;
    setLocationLoading(true);
    setLocationFallback(null);
    setLocationBotRequested(throughBot);
    setError("");
    try {
      if (persistentCityEnabled && !throughBot) {
        // Request from the tap itself, before network calls can lose the user gesture.
        const result = await requestCityLocation(telegram()?.LocationManager);
        if (result.status !== "success") {
          setLocationFallback(result.status);
          return;
        }
        const calc = calculation || (await calculate());
        if (!calc) throw new Error("EMPTY_CART");
        const challenge = await withAuth((authToken) => api.createCashLocationChallenge(authToken, {
          calculation_token: calc.calculation_token,
          send_prompt: false,
        }), token);
        const verified = challenge.status === "VERIFIED" ? challenge : await withAuth((authToken) =>
          api.verifyCashLocationChallenge(authToken, challenge.id, result.location), token);
        setCashLocation(verified);
        setLocationFallback(cityLocationFailure(verified));
        if (verified.status === "VERIFIED") {
          const contact = await withAuth((authToken) => api.contact(authToken), token);
          setVerifiedContact(contact);
        }
        return;
      }
      const calc = calculation || (await calculate());
      if (!calc) throw new Error("EMPTY_CART");
      const challenge = await withAuth((authToken) => api.createCashLocationChallenge(authToken, {
        calculation_token: calc.calculation_token,
        send_prompt: true,
      }), token);
      setCashLocation(challenge);
      // Telegram may destroy the current WebView as soon as the bot chat opens.
      // Persist synchronously so the verified challenge can be restored on return.
      saveCheckoutProgress(checkoutSignature, calc, challenge);
      if (challenge.status !== "PENDING") return;
      if (challenge.bot_url) {
        openTelegramLink(challenge.bot_url);
      }
    } catch (err) {
      if (persistentCityEnabled) setLocationFallback("retry");
      setError(errorText(err, locale));
    } finally {
      setLocationLoading(false);
    }
  }

  function askConfirm(input: Omit<ConfirmDialogState, "resolve">): Promise<boolean> {
    return new Promise((resolve) => setConfirmDialog({ ...input, resolve }));
  }

  function closeConfirm(confirmed: boolean) {
    confirmDialog?.resolve(confirmed);
    setConfirmDialog(null);
  }

  async function submitOrder() {
    if (!token || submitting) return;
    if (activeOrder && !allowConcurrentDevOrders) {
      setError(activeOrderExistsText(locale));
      replaceRoute({ name: "order", id: activeOrder.id });
      return;
    }
    const deliverySelected = fulfillmentType === "delivery";
    const deliveryMinimum = data.runtime?.delivery_minimum_order_minor ?? 0;
    if (deliverySelected && subtotal < deliveryMinimum) {
      setError(deliveryMinimumText(locale, deliveryMinimum, subtotal));
      return;
    }
    if (deliverySelected && (!draft.street.trim() || !draft.houseNumber.trim())) {
      setError(checkoutCopy(locale).nextAddress);
      return;
    }
    if (!deliverySelected && !reservationLocations.some((location) => location.code === draft.pickupLocationCode && location.pickup_open !== false)) {
      setError(checkoutCopy(locale).pickupLocationClosed);
      return;
    }
    if (!deliverySelected && !draft.pickupAt) {
      setError(checkoutCopy(locale).pickupTimeRequired);
      return;
    }
    if (deliverySelected && deliveryTimingEnabled && !deliverySlots?.asap) {
      setError(checkoutCopy(locale).nextDeliveryTime);
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const calc = calculation || (await calculate());
      if (!calc) throw new Error("EMPTY_CART");
      if (paymentMethod === "cash" && cashLocationRequired && !savedCityVerified && cashLocation?.status !== "VERIFIED") {
        setError(checkoutCopy(locale).cashLocationRequired);
        return;
      }
      if (!termsAccepted) {
        setError(t(locale, "termsRequired"));
        return;
      }
      if (paymentMethod === "crypto") {
        const confirmed = await askConfirm({
          title: cryptoConfirmTitle(locale),
          message: cryptoConfirmText(locale, calc.total_minor),
          confirmLabel: cryptoConfirmButton(locale),
          cancelLabel: cryptoCancelButton(locale),
        });
        if (!confirmed) return;
      }
      const order = await withAuth((authToken) => api.createOrder(
        authToken,
        {
          calculation_token: calc.calculation_token,
          address: deliverySelected ? buildCheckoutAddress(draft, locale) : "",
          comment: draft.comment.trim(),
          fulfillment_type: fulfillmentType,
          pickup_location_code: deliverySelected ? undefined : draft.pickupLocationCode,
          pickup_at: deliverySelected ? undefined : draft.pickupAt,
          delivery_time_mode: deliverySelected ? "ASAP" : undefined,

          payment_method: paymentMethod,
          cash_location_challenge_id: paymentMethod === "cash" ? cashLocation?.id : undefined,
          terms_accepted: termsAccepted,
          terms_version: termsVersion,
          locale,
        },
        pendingIdempotencyKey(location.code),
      ), token);
      clearCart(location.code);
      clearCheckoutProgress();
      resetPendingIdempotencyKey(location.code);
      setCart(loadCart(location.code));
      setCalculation(null);
      setCashLocation(null);
      setTermsAccepted(false);
      mergeOrder(order);
      replaceRoute({ name: "order", id: order.id });
    } catch (err) {
      setError(errorText(err, locale));
      const code = typeof err === "object" && err && "code" in err ? String((err as { code: unknown }).code) : "";
      if (!deliverySelected && (code === "PICKUP_SLOT_UNAVAILABLE" || code === "PICKUP_UNAVAILABLE")) {
        updateDraft({ pickupAt: "" });
        try {
          setPickupSlots(await withAuth((authToken) => api.pickupSlots(authToken), token));
          if (code === "PICKUP_UNAVAILABLE") setReservationLocations((await withAuth((authToken) => api.reservationLocations(authToken), token)).locations);
        } catch {
          setPickupSlots({ timezone: "Europe/Belgrade", date: "", slots: [] });
        }
      }
      if (deliverySelected && (code === "DELIVERY_SLOT_UNAVAILABLE" || code === "DELIVERY_TIMING_UNAVAILABLE")) {
        updateDraft({ deliveryRequestedAt: "" });
        resetPendingIdempotencyKey(location.code);
        try {
          setDeliverySlots(await withAuth((authToken) => api.deliverySlots(authToken), token));
        } catch {
          setDeliverySlots({ timezone: "Europe/Belgrade", date: "", slots: [] });
        }
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function submitAddition(order: Order) {
    if (!token || additionSubmitting || !additionSignature) return;
    if (!order.can_add_items) {
      setError(additionBlockedText(order, locale));
      return;
    }
    setAdditionSubmitting(true);
    setError("");
    try {
      const calc = additionCalculation || (await calculateAddition(order.id));
      if (!calc) throw new Error("EMPTY_CART");
      const updated = await withAuth((authToken) => api.addOrderItems(
        authToken,
        order.id,
        {
          calculation_token: calc.calculation_token,
          expected_version: order.version,
        },
        pendingAdditionIdempotencyKey(order.id, additionSignature),
      ), token);
      resetPendingAdditionIdempotencyKey(order.id);
      setAdditionCart({ version: 1, lines: {} });
      setAdditionCalculation(null);
      mergeOrder(updated);
      replaceRoute({ name: "order", id: updated.id });
    } catch (err) {
      setError(errorText(err, locale));
      try {
        const fresh = await withAuth((authToken) => api.getOrder(authToken, order.id), token);
        mergeOrder(fresh);
      } catch {
        // Status refresh is best-effort after a failed addition.
      }
    } finally {
      setAdditionSubmitting(false);
    }
  }

  function mergeOrder(order: Order) {
    setData((current) => {
      const existing = current.orders.find((entry) => entry.id === order.id);
      if (existing?.version === order.version
        && existing.can_add_items === order.can_add_items
        && existing.add_items_until === order.add_items_until
        && existing.add_items_reason === order.add_items_reason) return current;
      return {
        ...current,
        orders: [order, ...current.orders.filter((entry) => entry.id !== order.id)],
      };
    });
  }

  async function loadMoreOrders() {
    if (!token || !ordersPage.has_more) return;
    const limit = ordersPage.limit || 20;
    const offset = (ordersPage.offset || 0) + limit;
    const response = await withAuth((authToken) => api.listOrders(authToken, { limit, offset }), token);
    setData((current) => {
      const seen = new Set(current.orders.map((order) => order.id));
      return {
        ...current,
        orders: [...current.orders, ...response.orders.filter((order) => !seen.has(order.id))],
      };
    });
    setOrdersPage(orderPageMeta(response));
  }

	async function submitReservation() {
		if (!token || !reservationLocation || !selectedReservation || reservationSubmitting) return;
		setReservationSubmitting(true);
		setError("");
		const key = reservationIdempotencyKey || crypto.randomUUID();
		if (!reservationIdempotencyKey) setReservationIdempotencyKey(key);
		try {
			const created = await withAuth((authToken) => api.createReservation(authToken, {
				location_code: reservationLocation,
				date: selectedReservation.date,
				start_hour: Math.floor(selectedReservation.minute / 60),
				start_minute: selectedReservation.minute,
				guests: reservationGuests,
				locale,
			}, key), token);
			setReservation(created);
			setSelectedReservation(null);
			setReservationIdempotencyKey("");
			haptic();
		} catch (err) {
			if (typeof err === "object" && err !== null && "code" in err && err.code === "RESERVATION_LOCATION_CLOSED") {
				setReservationLocations((current) => current.map((location) => location.code === reservationLocation ? { ...location, is_open: false } : location));
				setReservationAvailability(null);
				setSelectedReservation(null);
			}
			setError(errorText(err, locale));
		} finally {
			setReservationSubmitting(false);
		}
	}

	async function cancelCurrentReservation() {
		if (!token || !reservation || reservationSubmitting) return;
		const confirmed = await askConfirm({
			title: bookingCopy(locale).cancelTitle,
			message: bookingCopy(locale).cancelMessage,
			confirmLabel: bookingCopy(locale).cancelConfirm,
		});
		if (!confirmed) return;
		setReservationSubmitting(true);
		setError("");
		try {
			await withAuth((authToken) => api.cancelReservation(authToken, reservation.id), token);
			setReservation(null);
			setReservationLocation("");
			setReservationAvailability(null);
			haptic();
		} catch (err) {
			setError(errorText(err, locale));
		} finally {
			setReservationSubmitting(false);
		}
	}

  if (publicInformationRoute) {
    return (
      <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={cartQuantity} header={ui.brand} runtime={data.runtime} session={data.session} dayOffOverlayOpen={dayOffBlocked} onViewMenu={viewMenuDuringDayOff} location={location} onChangeLocation={chooseAnotherLocation}>
        <PublicInformation route={route} locale={locale} support={data.runtime?.support_text || "@Tako_Lako_N"} />
      </Shell>
    );
  }

  if (loading && !data.runtime) {
    return <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={0} header={ui.brand}><div className="state">{ui.loading}</div></Shell>;
  }

  if (!data.runtime) {
    return (
      <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={0} header={ui.brand}>
        {devSandbox ? <DevSandboxUnavailable locale={locale} /> : <PublicBotLanding locale={locale} />}
      </Shell>
    );
  }

  const content =
    route.name === "dish" ? (
      <Dish item={itemLookup.get(route.id)} line={cart.lines[route.id]} onSetLine={setLine} locale={locale} />
    ) : route.name === "add" ? (
      routedOrder && (routedOrder.menu_location_code || "telep") !== location.code ? <div className="state">
        <p>{locationCopy(locale).orderLocation} <strong>{reservationLocationName(routedOrder.menu_location_code || "telep", locale)}</strong></p>
        <button type="button" onClick={onChangeLocation}>{locationCopy(locale).change}</button>
      </div> : <AddToOrder
        order={fullOrderFromCache(data.orders, route.id)}
        locale={locale}
        categories={data.categories}
        lines={availableAdditionLines}
        cart={additionCart}
        subtotal={additionSubtotal}
        calculation={additionCalculation}
        submitting={additionSubmitting}
        onSetLine={setAdditionLine}
        onCalculate={calculateAddition}
        onSubmit={submitAddition}
      />
    ) : route.name === "cart" ? (
      <Cart lines={cartLines} itemLookup={itemLookup} subtotal={subtotal} total={total} checkoutOpen={checkoutOpen} checkoutClosedLabel={checkoutClosedText(data.runtime, locale, location)} activeOrder={allowConcurrentDevOrders ? undefined : activeOrder} locale={locale} onSetLine={setLine} onRemoveLine={removeCartLine} />
    ) : route.name === "checkout" ? (
      activeOrder && !allowConcurrentDevOrders ? <ActiveOrderLock order={activeOrder} locale={locale} /> : <Checkout
        lines={availableCartLines}
        draft={draft}
        calculation={calculation}
        subtotal={subtotal}
        total={total}
        checkoutOpen={checkoutOpen}
        checkoutClosedLabel={checkoutClosedText(data.runtime, locale, location)}
        locale={locale}
        fulfillmentType={fulfillmentType}
        deliveryEnabled={deliveryEnabled}
        pickupSlots={pickupSlots}
        deliverySlots={deliverySlots}
        deliveryTimingEnabled={deliveryTimingEnabled}
        deliveryMinimumOrderMinor={data.runtime?.delivery_minimum_order_minor ?? 0}
        pickupLocation={reservationLocations.find((item) => item.code === location.code)}
        pickupEnabled={data.runtime?.pickup_enabled !== false}
        paymentMethod={paymentMethod}
        paymentMethods={paymentMethods}
        cashLocation={cashLocation}
        cashLocationRequired={cashLocationRequired && !savedCityVerified}
        persistentCityEnabled={persistentCityEnabled}
        locationFallback={locationFallback}
        locationBotRequested={locationBotRequested}
        onOpenLocationBot={() => confirmCashLocation(true)}
        cashLocationRadiusMeters={data.runtime?.cash_location_radius_meters || 12000}
        termsUrl={data.runtime?.terms_url || ""}
        termsAccepted={termsAccepted}
        locationLoading={locationLoading}
        submitting={submitting}
        onDraft={updateDraft}
        onFulfillmentType={updateFulfillmentType}
        onPaymentMethod={setPaymentMethod}
        onTermsAccepted={setTermsAccepted}
        onConfirmCashLocation={confirmCashLocation}
        onCalculate={calculate}
        onSubmit={submitOrder}
      />
    ) : route.name === "order" ? (
      <OrderScreen order={fullOrderFromCache(data.orders, route.id)} locale={locale} onAdd={() => navigate({ name: "add", id: route.id })} />
    ) : route.name === "orders" ? (
      <Orders orders={data.orders} page={ordersPage} locale={locale} onLoadMore={loadMoreOrders} />
		) : route.name === "booking" ? (
			<Booking
				locale={locale}
				session={data.session}
				reservation={reservation}
				locations={reservationLocations}
				locationCode={reservationLocation}
				availability={reservationAvailability}
				guests={reservationGuests}
				day={reservationDay}
				selected={selectedReservation}
				loading={reservationLoading}
				submitting={reservationSubmitting}
				onLocation={(code) => { setReservationLocation(code); setReservationGuests(Math.min(2, reservationLocations.find((location) => location.code === code)?.max_guests || 2)); setReservationAvailability(null); setReservationDay(""); setSelectedReservation(null); setReservationIdempotencyKey(""); }}
				onGuests={(guests) => { setReservationGuests(guests); setReservationDay(""); setSelectedReservation(null); setReservationIdempotencyKey(""); }}
				onDay={(day) => { setReservationDay(day); setSelectedReservation(null); }}
				onSelect={(date, minute) => { setSelectedReservation({ date, minute }); setReservationIdempotencyKey(""); }}
				onSubmit={submitReservation}
				onCancel={cancelCurrentReservation}
			/>
    ) : (
      <Menu categories={data.categories} cart={cart} locale={locale} onSetLine={setLine} />
    );

  return (
    <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={cartQuantity} header={ui.brand} runtime={data.runtime} session={data.session} dayOffOverlayOpen={dayOffBlocked} onViewMenu={viewMenuDuringDayOff} location={location} onChangeLocation={chooseAnotherLocation}>
      <div className="current-location">
        <span><strong>{reservationLocationName(location.code, locale, location.name)}</strong> · {location.address}</span>
        <button type="button" disabled={submitting || additionSubmitting} onClick={chooseAnotherLocation}>{locationCopy(locale).change}</button>
      </div>
      {error && (
        <div className="notice error">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}
      {route.name === "menu" && !locationDayOff && data.runtime?.delivery_enabled === false && (
        <div className="closed-banner" role="status">{ui.deliveryTemporarilyClosed}</div>
      )}
      {route.name === "menu" && !data.session && !devSandbox && <OpenInTelegramCard locale={locale} />}
      {content}
      {cartQuantity > 0 && route.name !== "checkout" && route.name !== "cart" && route.name !== "add" && (
        <button className="cart-float" onClick={() => navigate({ name: "cart" })}>
          <Icon name="cart" size={18} />
          <span className="cart-float-count" aria-label={`${cartQuantity} ${ui.unitShort}`}>
            <span>{cartQuantity}</span>
            <small>{ui.unitShort}</small>
          </span>
          <span className="cart-float-divider" aria-hidden="true" />
          <strong className="cart-float-total">{money(total)}</strong>
        </button>
      )}
      {confirmDialog && <ConfirmDialog dialog={confirmDialog} locale={locale} onClose={closeConfirm} />}
    </Shell>
  );

  function viewMenuDuringDayOff() {
    setDayOffMenuVisible(true);
    navigate({ name: "menu" });
  }

  function chooseAnotherLocation() {
    replaceRoute({ name: "menu" });
    onChangeLocation();
  }
}

function initialClientRoute(): Route {
  return routeFromStartParam(currentRoute(), miniAppStartParam());
}

function ConfirmDialog({ dialog, locale, onClose }: { dialog: ConfirmDialogState; locale: Locale; onClose(confirmed: boolean): void }) {
  return (
    <div className="dialog-backdrop" role="presentation" onClick={() => onClose(false)}>
      <section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="confirm-title">{dialog.title}</h2>
        <p>{dialog.message}</p>
        <div className="dialog-actions">
          <button type="button" onClick={() => onClose(false)}>{dialog.cancelLabel || clientCopy(locale).cancel}</button>
          <button className="primary" type="button" onClick={() => onClose(true)}>{dialog.confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}

function isPortalPath(): boolean {
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  return pathname === "/";
}

function PortalLanding({ locale }: { locale: Locale }) {
  const copy = clientCopy(locale);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      window.location.assign(clientBotMiniAppURL);
    }, 900);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <main className="portal-page">
      <section className="portal-card">
        <h1>{copy.portalTitle}</h1>
        <a
          className="portal-button"
          href={clientBotMiniAppURL}
          onClick={(event) => {
            event.preventDefault();
            window.location.assign(clientBotMiniAppURL);
          }}
        >
          {copy.openMiniApp}
          <Icon name="chevron-right" size={18} />
        </a>
        <small>{copy.portalHint}</small>
      </section>
    </main>
  );
}

function PublicBotLanding({ locale }: { locale: Locale }) {
  const copy = clientCopy(locale);
  return (
    <section className="bot-landing">
      <h1>{copy.portalTitle}</h1>
      <TelegramBotButton label={copy.openMiniApp} />
      <small>{copy.portalHint}</small>
    </section>
  );
}

function DevSandboxUnavailable({ locale }: { locale: Locale }) {
  const copy = clientCopy(locale);
  return (
    <section className="state dev-sandbox-unavailable">
      <strong>{copy.devUnavailable}</strong>
      <span>{copy.devUnavailableText}</span>
      <button className="primary" type="button" onClick={() => window.location.reload()}>{copy.refreshDev}</button>
    </section>
  );
}

function OpenInTelegramCard({ locale }: { locale: Locale }) {
  const copy = clientCopy(locale);
  return (
    <section className="telegram-open-card">
      <div>
        <strong>{copy.openBotTitle}</strong>
        <p>{copy.openBotText}</p>
      </div>
      <TelegramBotButton label={copy.openBot} compact />
    </section>
  );
}

function TelegramBotButton({ label, compact = false }: { label: string; compact?: boolean }) {
  return (
    <a
      className={compact ? "telegram-button compact" : "telegram-button"}
      href={clientBotMiniAppURL}
      onClick={(event) => {
        event.preventDefault();
        openTelegramLink(clientBotMiniAppURL);
      }}
    >
      {label}
      <Icon name="chevron-right" size={18} />
    </a>
  );
}

function PublicInformation({ route, locale, support }: { route: Route; locale: Locale; support: string }) {
  if (route.name === "support") return <Support support={support} locale={locale} />;

  const Page = route.name === "terms"
    ? Terms
    : route.name === "returns"
      ? Returns
      : Privacy;

  return (
    <Suspense fallback={<div className="state">{clientCopy(locale).loading}</div>}>
      <Page locale={locale} />
    </Suspense>
  );
}

function Shell({
  children,
  locale,
  route,
  header,
  cartQuantity,
  runtime,
  session,
  dayOffOverlayOpen = false,
  onViewMenu,
  location,
  onChangeLocation,
  onLocale,
}: {
  children: React.ReactNode;
  locale: Locale;
  route: Route;
  header: string;
  cartQuantity: number;
  runtime?: AppData["runtime"];
  session?: Session | null;
  dayOffOverlayOpen?: boolean;
  onViewMenu?: () => void;
  location?: RestaurantLocation;
  onChangeLocation?: () => void;
  onLocale: (locale: Locale) => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const copy = clientCopy(locale);
  const isRoot = route.name === "menu";
  const showLocale = isRoot || isPublicInformationRoute(route);
  const showClosedBanner = runtime && !runtime.accepting_orders && !dayOffOverlayOpen;
  const branchHoliday = location && isLocationDayOff(runtime) ? location : undefined;
  const orderHours = runtime?.order_open_time && runtime.order_cutoff_time
    ? `${runtime.order_open_time}–${runtime.order_cutoff_time}`
    : "10:00–21:00";

  return (
    <div className={dayOffOverlayOpen ? "app-shell is-day-off-blocked" : "app-shell"}>
      <header className="app-header" inert={dayOffOverlayOpen}>
        <div className="top-row">
          <div className="header-main">
            {!isRoot && (
              <button className="icon-button" onClick={() => window.history.back()} aria-label={copy.back}>
                <Icon name="arrow-left" size={20} />
              </button>
            )}
            {isRoot && <span className="brand-mark" aria-hidden="true">TL</span>}
            <div className="brand">
              <strong>{header}{devSandbox && <em className="dev-environment-badge">DEV</em>}</strong>
              <span className="worktime" aria-label={`${copy.orderHoursAria}: ${orderHours}`}>
                <span>{copy.orderHours}</span>
                <strong>{orderHours}</strong>
              </span>
            </div>
          </div>
          <div className="header-actions">
			<div className="profile-actions">
						<ProfileBadge session={session} />
						<button className="client-more-trigger" type="button" aria-label={locale === "ru" ? "Ещё" : locale === "sr" ? "Još" : "More"} aria-expanded={moreOpen} onClick={() => setMoreOpen((open) => !open)}><Icon name="more" size={20} /></button>
					</div>
            {showLocale && (
              <div className="locale">
                {(["ru", "sr", "en"] as Locale[]).map((entry) => (
                  <button key={entry} className={entry === locale ? "active" : ""} onClick={() => onLocale(entry)}>
                    {entry.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {showClosedBanner && (branchHoliday
          ? <div className="closed-banner branch-day-banner" role="status">
            <Icon name="location" size={20} />
            <strong>{locationDayOffTitle(branchHoliday, locale)}</strong>
          </div>
          : <div className="closed-banner">{checkoutClosedText(runtime, locale)}</div>)}
        <nav className="nav">
          <a className={route.name === "menu" ? "active" : ""} href="#/">
            {t(locale, "menu")}
          </a>
          <a className={route.name === "cart" ? "active" : ""} href="#/cart">
            {t(locale, "cart")}{cartQuantity ? ` · ${cartQuantity}` : ""}
          </a>
          <a className={route.name === "orders" ? "active" : ""} href="#/orders">
            {t(locale, "orders")}
          </a>
          <a className={route.name === "booking" ? "active" : ""} href="#/booking">
            {t(locale, "booking")}
          </a>
        </nav>
        {isOwnerTelegramId(session?.telegram_user_id) && <OwnerRoleSwitch activeRole="CLIENT" locale={locale} />}
      </header>
		{moreOpen && createPortal(
			<div className="client-popover-layer" onClick={() => setMoreOpen(false)}>
				<div className="client-more-menu" role="menu" onClick={(event) => event.stopPropagation()}>
					<a role="menuitem" href="#/support" onClick={() => setMoreOpen(false)}>{t(locale, "support")}</a>
					<a role="menuitem" href="#/terms" onClick={() => setMoreOpen(false)}>{locale === "ru" ? "Условия" : locale === "sr" ? "Uslovi" : "Terms"}</a>
					<a
						className="developer-menu-link"
						href={developerTelegramURL}
						role="menuitem"
						onClick={(event) => {
							event.preventDefault();
							setMoreOpen(false);
							openTelegramLink(developerTelegramURL);
						}}
					>
						<strong>{locale === "ru" ? "Нашли баг?" : locale === "sr" ? "Pronašli ste grešku?" : "Found a bug?"}</strong>
						<small>{locale === "ru" ? "Связаться с разработчиком" : locale === "sr" ? "Kontaktirajte developera" : "Contact the developer"}</small>
					</a>
				</div>
			</div>,
			document.body,
		)}
      <main className="app-content" inert={dayOffOverlayOpen}>{children}</main>
      {dayOffOverlayOpen && onViewMenu && <DayOffOverlay locale={locale} runtime={runtime} onViewMenu={onViewMenu} location={branchHoliday} onChangeLocation={onChangeLocation} />}
    </div>
  );
}

function DayOffOverlay({ locale, runtime, onViewMenu, location, onChangeLocation }: {
  locale: Locale;
  runtime?: AppData["runtime"];
  onViewMenu: () => void;
  location?: RestaurantLocation;
  onChangeLocation?: () => void;
}) {
  const nextOpening = location ? "" : formatNextOpening(runtime?.next_opening, locale, runtime?.timezone);
  const title = location ? locationDayOffTitle(location, locale) : dayOffTitle(runtime, locale);

  return (
    <div className="day-off-overlay" role="dialog" aria-modal="true" aria-labelledby="day-off-title">
      <section className={location ? "day-off-card branch-day-card" : "day-off-card"}>
        {location
          ? <span className="branch-day-address"><Icon name="location" size={18} />{location.address}</span>
          : <span className="day-off-kicker">Tako Lako</span>}
        <h1 id="day-off-title">{title}</h1>
        <p>{location ? (locale === "ru" ? "Заказы не принимаем." : locale === "sr" ? "Ne primamo porudžbine." : "We’re not taking orders.") : t(locale, "dayOffMessage")}</p>
        {nextOpening && (
          <small className="next-opening">
            <span>{t(locale, "nextOpening")}</span> <strong>{nextOpening}</strong>
          </small>
        )}
        <div className="day-off-actions">
          {location && onChangeLocation
            ? <button className="primary branch-day-change" type="button" autoFocus onClick={onChangeLocation}>
              {locationCopy(locale).change}<Icon name="chevron-right" size={18} />
            </button>
            : <a className="day-off-booking" href="#/booking">{bookingCopy(locale).title}</a>}
          <button className="day-off-menu" type="button" onClick={onViewMenu}>
            {location ? (locale === "ru" ? "Закрыть" : locale === "sr" ? "Zatvori" : "Close") : t(locale, "viewMenu")}
          </button>
        </div>
      </section>
    </div>
  );
}

function ProfileBadge({ session }: { session?: Session | null }) {
  if (!session?.telegram_user_id) return null;
  const label = profileLabel(session);
  const initials = profileInitials(session);
  const content = (
    <>
      <span className="profile-avatar">
        <span>{initials}</span>
        {session.photo_url && <img src={session.photo_url} alt="" loading="lazy" referrerPolicy="no-referrer" />}
      </span>
      <span>{label}</span>
    </>
  );
  const username = (session.username || "").trim().replace(/^@+/, "");
  if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) return <div className="profile-badge" title={label}>{content}</div>;
  const href = `https://t.me/${username}`;
  return (
    <a
      className="profile-badge"
      href={href}
      title={label}
      onClick={(event) => {
        event.preventDefault();
        openTelegramLink(href);
      }}
    >
      {content}
    </a>
  );
}

function OwnerRoleSwitch({ activeRole, locale }: { activeRole: Role; locale: Locale }) {
  const copy = clientCopy(locale);
  const labels: Record<Role, string> = { CLIENT: copy.roleClient, ADMIN: copy.roleAdmin, KITCHEN: copy.roleKitchen, COURIER: copy.roleCourier };
  return (
    <div className="role-switch" aria-label={clientCopy(locale).ownerRoleSwitch}>
      {roleLinks(activeRole).map((link) => (
        <a key={link.role} className={link.active ? "active" : ""} href={link.href}>
          {labels[link.role]}
        </a>
      ))}
    </div>
  );
}

function menuDisplayItems(categories: AppData["categories"]) {
  const entries = categories.flatMap((category, categoryIndex) => category.items.map((item, itemIndex) => ({
    categoryIndex,
    categorySort: category.sort_order,
    item,
    itemIndex,
  })));
  return [...entries]
    .sort((left, right) => Number(right.item.discount_percent > 0) - Number(left.item.discount_percent > 0) ||
      left.categorySort - right.categorySort ||
      left.item.sort_order - right.item.sort_order ||
      left.categoryIndex - right.categoryIndex ||
      left.itemIndex - right.itemIndex)
    .map(({ item }, visualIndex) => ({ item, visualIndex }));
}

function comboSavingsText(locale: Locale): string {
  return locale === "sr" ? "Ušteda do 10%" : locale === "en" ? "Save up to 10%" : "Выгода до 10%";
}

function MenuPrice({ item }: { item: MenuItem }) {
  const hasDiscount = item.discount_percent > 0 && item.original_price_minor > item.price_minor;
  if (!hasDiscount) return <strong>{money(item.price_minor)}</strong>;
  return (
    <span className="sale-price">
      <span className="sale-discount-badge">−{item.discount_percent}%</span>
      <span className="sale-price-values">
        <del>{money(item.original_price_minor)}</del>
        <strong>{money(item.price_minor)}</strong>
      </span>
    </span>
  );
}

function Menu({ categories, cart, locale, onSetLine }: { categories: AppData["categories"]; cart: CartState; locale: Locale; onSetLine: (item: MenuItem, quantity: number) => void }) {
  const copy = clientCopy(locale);
  const [comboIndex, setComboIndex] = useState(0);
  const comboCategory = categories.find((category) => isComboCategory(category.id));
  const regularCategories = categories.filter((category) => !isComboCategory(category.id));
  const regularItems = menuDisplayItems(regularCategories);
  const menuTitle = locale === "sr" ? "Meni" : locale === "en" ? "Menu" : "Меню";
  const groups = [
    ...(comboCategory?.items.length ? [{ key: "combo", title: comboCategory.title, items: menuDisplayItems([comboCategory]), combo: true }] : []),
    { key: "menu", title: menuTitle, items: regularItems, combo: false },
  ];
  if (!comboCategory?.items.length && !regularItems.length) return <div className="state">{locationCopy(locale).empty}</div>;
  return (
    <div className="page">
      <section className="menu-section">
        {groups.map(({ key, title, items, combo }) => (
          <section className="menu-group" key={key}>
            <div className="menu-group-head"><h2>{title}</h2></div>
            <div
              id={combo ? "combo-strip" : undefined}
              className={combo ? "combo-strip" : "menu-grid"}
              onScroll={combo ? (event) => {
                const strip = event.currentTarget;
                const card = strip.firstElementChild as HTMLElement | null;
                const step = card ? card.offsetWidth + parseFloat(getComputedStyle(strip).columnGap || "0") : strip.clientWidth;
                setComboIndex(Math.min(items.length - 1, Math.max(0, Math.round(strip.scrollLeft / step))));
              } : undefined}
            >
                {items.map(({ item, visualIndex }) => {
                  const qty = cart.lines[item.id]?.quantity || 0;
                  const minQuantity = itemMinQuantity(item);
                  const { description } = splitRecommendationDescription(item.description);
                  const savingsText = combo ? comboSavingsText(locale) : "";
                  return (
                    <article className={`${qty > 0 ? "dish-card in-cart" : "dish-card"}${combo ? " combo-card" : ""}`} key={item.id}>
                      <DishVisual item={item} visualIndex={visualIndex} locale={locale} showBadge={!combo} asButton onClick={() => navigate({ name: "dish", id: item.id })} />
                      <div className="dish-body">
                        <button className="link-title" onClick={() => navigate({ name: "dish", id: item.id })}>
                          {item.title}
                        </button>
                        {combo ? (
                          <div className="combo-contents">
                            <ul>{description.split(" • ").map((part) => {
                              const [quantity, name] = part.split(" × ");
                              return <li key={part}><b>{quantity}×</b><span>{name}</span></li>;
                            })}</ul>
                          </div>
                        ) : <p>{description}</p>}
                        <div className="meta-row">
                          {combo ? (
                            <>
                              <MenuPrice item={item} />
                              <span className="combo-savings-inline">{savingsText}</span>
                            </>
                          ) : (
                            <>
                              <span>{localizedWeightText(item.weight_text, locale)}</span>
                              <MenuPrice item={item} />
                            </>
                          )}
                        </div>
                        <div className="row-actions">
                          {qty > 0 ? (
                            <Qty value={qty} locale={locale} onMinus={() => onSetLine(item, qty <= minQuantity ? 0 : qty - 1)} onPlus={() => onSetLine(item, qty + 1)} />
                          ) : (
                            <button className="primary add-only" onClick={() => onSetLine(item, minQuantity)}>
                              {copy.addToCart}{minQuantity > 1 ? ` · ${minQuantity} ${copy.unitShort}` : ""}
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
            </div>
            {combo && (
              <div className="combo-pages">
                {items.map(({ item }, index) => (
                  <button
                    key={item.id}
                    className={index === comboIndex ? "active" : ""}
                    type="button"
                    aria-label={copy.combo(index + 1)}
                    onClick={() => {
                      const strip = document.getElementById("combo-strip");
                      const card = strip?.children[index] as HTMLElement | undefined;
                      if (strip && card) strip.scrollTo({ left: card.offsetLeft, behavior: "smooth" });
                    }}
                  />
                ))}
              </div>
            )}
          </section>
        ))}
      </section>
    </div>
  );
}

function AddToOrder({
  order,
  locale,
  categories,
  lines,
  cart,
  subtotal,
  calculation,
  submitting,
  onSetLine,
  onCalculate,
  onSubmit,
}: {
  order?: Order;
  locale: Locale;
  categories: AppData["categories"];
  lines: CartLine[];
  cart: CartState;
  subtotal: number;
  calculation: Calculation | null;
  submitting: boolean;
  onSetLine: (item: MenuItem, quantity: number) => void;
  onCalculate: (orderId: string) => Promise<Calculation | null>;
  onSubmit: (order: Order) => Promise<void>;
}) {
  const copy = clientCopy(locale);
  const signature = lines.map((line) => `${line.itemId}:${line.quantity}:${line.unitPriceMinor}:${line.menuVersion}`).sort().join("|");
  useEffect(() => {
    if (order?.id && lines.length) void onCalculate(order.id).catch(() => undefined);
  }, [order?.id, lines.length, signature]);
  if (!order) return <div className="state">{copy.orderLoading}</div>;
  const flatItems = menuDisplayItems(categories);
  const disabledReason = order.can_add_items ? "" : additionBlockedText(order, locale);
  const amount = calculation?.subtotal_minor || subtotal;
  return (
    <div className="page add-order-page">
      <section className={order.can_add_items ? "addition-panel" : "addition-panel blocked"}>
        <div>
          <span className="eyebrow">{copy.addition}</span>
          <h1>{copy.toOrder(order.public_number)}</h1>
          <p>{order.can_add_items ? <>{copy.timeRemaining} <Countdown value={order.add_items_until} locale={locale} /></> : disabledReason}</p>
        </div>
        <button className="secondary" type="button" onClick={() => navigate({ name: "order", id: order.id })}>
          {copy.backToOrder}
        </button>
      </section>
      <section className="menu-section">
        <div className="menu-grid">
          {flatItems.map(({ item, visualIndex }) => {
            const qty = cart.lines[item.id]?.quantity || 0;
            const alreadyInOrder = order.items.some((entry) => entry.menu_item_id === item.id);
            const startQuantity = alreadyInOrder ? 1 : itemMinQuantity(item);
            const minSelectedQuantity = alreadyInOrder ? 1 : itemMinQuantity(item);
            const { description } = splitRecommendationDescription(item.description);
            const isCombo = isComboCategory(item.category_id);
            return (
              <article className={qty > 0 ? "dish-card in-cart" : "dish-card"} key={item.id}>
                <DishVisual item={item} visualIndex={visualIndex} locale={locale} />
                <div className="dish-body">
                  <strong className="plain-title">{item.title}</strong>
                  <p>{description}</p>
                  <div className="meta-row">
                    {isCombo ? (
                      <>
                        <MenuPrice item={item} />
                        <span className="combo-savings-inline">{comboSavingsText(locale)}</span>
                      </>
                    ) : (
                      <>
                        <span>{localizedWeightText(item.weight_text, locale)}</span>
                        <MenuPrice item={item} />
                      </>
                    )}
                  </div>
                  <div className="row-actions">
                    {qty > 0 ? (
                      <Qty value={qty} locale={locale} onMinus={() => onSetLine(item, qty <= minSelectedQuantity ? 0 : qty - 1)} onPlus={() => onSetLine(item, qty + 1)} />
                    ) : (
                      <button className="primary add-only" disabled={!order.can_add_items} onClick={() => onSetLine(item, startQuantity)}>
                        {copy.add}{startQuantity > 1 ? ` · ${startQuantity} ${copy.unitShort}` : ""}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
      <div className="bottom-action add-bottom-action">
        <div className="addition-total">
          <span>{lines.length ? `${lines.reduce((sum, line) => sum + line.quantity, 0)} ${copy.positionsShort}` : copy.nothingSelected}</span>
          <strong>{money(amount)}</strong>
        </div>
        <button className="primary full" disabled={!order.can_add_items || submitting || !lines.length} onClick={() => void onSubmit(order)}>
          {submitting ? "..." : `${copy.addToOrder} · ${money(amount)}`}
        </button>
      </div>
    </div>
  );
}

function Dish({ item, line, locale, onSetLine }: { item?: MenuItem; line?: CartLine; locale: Locale; onSetLine: (item: MenuItem, quantity: number) => void }) {
  const [qty, setQty] = useState(line?.quantity || (item ? itemMinQuantity(item) : 1));
  if (!item) return <div className="state">{clientCopy(locale).dishNotFound}</div>;
  const minQuantity = itemMinQuantity(item);
  const { description } = splitRecommendationDescription(item.description);
  const isCombo = isComboCategory(item.category_id);
  return (
    <div className="page narrow dish-page">
      <DishVisual item={item} visualIndex={2} locale={locale} hero />
      <span className="eyebrow">Tako Lako special</span>
      <h1>{item.title}</h1>
      <p className="lead">{description}</p>
      <div className="panel-list">
        <div className="split">
          {isCombo ? (
            <>
              <MenuPrice item={item} />
              <span className="combo-savings-inline">{comboSavingsText(locale)}</span>
            </>
          ) : (
            <>
              <span>{localizedWeightText(item.weight_text, locale)}</span>
              <MenuPrice item={item} />
            </>
          )}
        </div>
      </div>
      <div className="bottom-action">
        <Qty value={qty} locale={locale} onMinus={() => setQty(Math.max(minQuantity, qty - 1))} onPlus={() => setQty(Math.min(99, qty + 1))} />
        <button className="primary" onClick={() => {
          onSetLine(item, qty);
          navigate({ name: "cart" });
        }}>
          {t(locale, "add")} · {money(item.price_minor * qty)}
        </button>
      </div>
    </div>
  );
}

function DishVisual({
  item,
  visualIndex,
  locale,
  hero = false,
  showBadge = true,
  asButton = false,
  onClick,
}: {
  item: MenuItem;
  visualIndex: number;
  locale: Locale;
  hero?: boolean;
  showBadge?: boolean;
  asButton?: boolean;
  onClick?: () => void;
}) {
  const src = menuPhotoURL(item.photo_path, item.version);
  const srcSet = menuPhotoSrcSet(item);
  const dimensions = menuPhotoDimensions(item, hero);
  const portraitPhoto = item.id === borjomiMenuItemID;
  const embeddedBadge = splitRecommendationDescription(item.description).recommendationBadge;
  const recommendationBadge = embeddedBadge || recommendationBadgeForItem(item, locale);
  const className = `${hero ? "hero-art" : "dish-art"} art-${visualIndex % 6}${src ? " has-photo" : ""}${portraitPhoto ? " portrait-photo" : ""}`;
  const content = (
    <>
      {recommendationBadge && <span className="recommendation-badge">{recommendationBadge}</span>}
      {src && (
        <img
          className="dish-photo"
          src={src}
          srcSet={srcSet}
          sizes={hero ? "(max-width: 720px) 100vw, 720px" : "(max-width: 720px) 45vw, 220px"}
          width={dimensions?.width}
          height={dimensions?.height}
          alt=""
          loading={hero ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={hero ? "high" : undefined}
          onError={(event) => {
            event.currentTarget.hidden = true;
            event.currentTarget.parentElement?.classList.add("photo-failed");
          }}
        />
      )}
      <span className="dish-emoji">{foodVisual(item.title)}</span>
      {showBadge && item.weight_text && <small className="dish-badge">{localizedWeightText(item.weight_text, locale)}</small>}
    </>
  );
  if (asButton) {
    return (
      <button className={className} type="button" onClick={onClick}>
        {content}
      </button>
    );
  }
  return <div className={className}>{content}</div>;
}

function Cart({
  lines,
  itemLookup,
  subtotal,
  total,
  checkoutOpen,
  checkoutClosedLabel,
  activeOrder,
  locale,
  onSetLine,
  onRemoveLine,
}: {
  lines: CartLine[];
  itemLookup: Map<string, MenuItem>;
  subtotal: number;
  total: number;
  checkoutOpen: boolean;
  checkoutClosedLabel: string;
  activeOrder?: OrderSummary;
  locale: Locale;
  onSetLine: (item: MenuItem, quantity: number) => void;
  onRemoveLine: (itemId: string) => void;
}) {
  const copy = clientCopy(locale);
  if (!lines.length) return <div className="state">{copy.emptyCart}</div>;
  const hasAvailableLines = lines.some((line) => itemLookup.has(line.itemId));
  return (
    <div className="page narrow cart-page">
      <h1>{t(locale, "cart")}</h1>
      <div className="list">
        {lines.map((line) => {
          const item = itemLookup.get(line.itemId);
          const isUnavailable = !item;
          return (
            <div className={isUnavailable ? "line unavailable-line" : "line"} key={line.itemId}>
              <div>
                <strong>{line.title}</strong>
                <span>{isUnavailable ? `0 × ${money(0)}` : `${line.quantity} × ${money(line.unitPriceMinor)}`}</span>
                {isUnavailable && <span className="danger-text">{copy.unavailable}</span>}
              </div>
              {item ? (
                <Qty value={line.quantity} locale={locale} onMinus={() => onSetLine(item, line.quantity <= itemMinQuantity(item) ? 0 : line.quantity - 1)} onPlus={() => onSetLine(item, line.quantity + 1)} />
              ) : (
                <button className="trash-button" type="button" aria-label={copy.removeUnavailable} onClick={() => onRemoveLine(line.itemId)}>
                  <Icon name="trash" size={18} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <Totals subtotal={subtotal} total={total} locale={locale} />
      {activeOrder ? (
        <ActiveOrderLock order={activeOrder} locale={locale} compact />
      ) : (
        <button className="primary full" disabled={!checkoutOpen || !hasAvailableLines} onClick={() => navigate({ name: "checkout" })}>
          {!checkoutOpen ? checkoutClosedLabel : hasAvailableLines ? `${t(locale, "goCheckout")} · ${money(total)}` : t(locale, "noAvailableItems")}
        </button>
      )}
    </div>
  );
}

function ActiveOrderLock({ order, locale, compact = false }: { order: OrderSummary; locale: Locale; compact?: boolean }) {
  const copy = activeOrderLockCopy(locale, order);
  return (
    <section className={compact ? "active-order-lock compact" : "page narrow active-order-lock"} aria-live="polite">
      <div>
        <span className="eyebrow">{copy.eyebrow}</span>
        <h2>{copy.title}</h2>
        <p>{copy.description}</p>
      </div>
      <button className="primary full" type="button" onClick={() => navigate({ name: "order", id: order.id })}>
        {copy.button}
      </button>
    </section>
  );
}

function Checkout({
  lines,
  draft,
  calculation,
  subtotal,
  total,
  checkoutOpen,
  checkoutClosedLabel,
  locale,
  fulfillmentType,
  deliveryEnabled,
  pickupSlots,
  deliverySlots,
  deliveryTimingEnabled,
  deliveryMinimumOrderMinor,
  pickupLocation,
  pickupEnabled,
  paymentMethod,
  paymentMethods,
  cashLocation,
  cashLocationRequired,
  persistentCityEnabled,
  locationFallback,
  locationBotRequested,
  onOpenLocationBot,
  cashLocationRadiusMeters,
  termsUrl,
  termsAccepted,
  locationLoading,
  submitting,
  onDraft,
  onFulfillmentType,
  onPaymentMethod,
  onTermsAccepted,
  onConfirmCashLocation,
  onCalculate,
  onSubmit,
}: {
  lines: CartLine[];
  draft: CheckoutDraft;
  calculation: Calculation | null;
  subtotal: number;
  total: number;
  checkoutOpen: boolean;
  checkoutClosedLabel: string;
  locale: Locale;
  fulfillmentType: FulfillmentType;
  deliveryEnabled: boolean;
  pickupSlots: PickupSlots | null;
  deliverySlots: DeliverySlots | null;
  deliveryTimingEnabled: boolean;
  deliveryMinimumOrderMinor: number;
  pickupLocation: ReservationLocation | undefined;
  pickupEnabled: boolean;
  paymentMethod: Extract<PaymentMethod, "cash" | "crypto">;
  paymentMethods: Array<Extract<PaymentMethod, "cash" | "crypto">>;
  cashLocation: CashLocationChallenge | null;
  cashLocationRequired: boolean;
  persistentCityEnabled: boolean;
  locationFallback: CityLocationFailure | null;
  locationBotRequested: boolean;
  onOpenLocationBot: () => Promise<void>;
  cashLocationRadiusMeters: number;
  termsUrl: string;
  termsAccepted: boolean;
  locationLoading: boolean;
  submitting: boolean;
  onDraft: (patch: Partial<CheckoutDraft>) => void;
  onFulfillmentType: (type: FulfillmentType) => void;
  onPaymentMethod: (method: Extract<PaymentMethod, "cash" | "crypto">) => void;
  onTermsAccepted: (accepted: boolean) => void;
  onConfirmCashLocation: () => Promise<void>;
  onCalculate: () => Promise<Calculation | null>;
  onSubmit: () => Promise<void>;
}) {
  useEffect(() => {
    if (lines.length) {
      void onCalculate().catch(() => undefined);
    }
  }, [fulfillmentType, lines.length]);
  const deliverySelected = fulfillmentType === "delivery";
  const locationRequired = paymentMethod === "cash" && cashLocationRequired;
  const locationVerified = !locationRequired || cashLocation?.status === "VERIFIED";
  const [permissionHelpStarted, setPermissionHelpStarted] = useState(false);
  useEffect(() => {
    if (locationVerified) setPermissionHelpStarted(false);
    else if (locationFallback === "denied") setPermissionHelpStarted(true);
  }, [locationFallback, locationVerified]);
  const showLocationHelp = persistentCityEnabled && !locationVerified && (permissionHelpStarted || locationFallback === "denied");
  const termsHref = termsUrl.trim() || routeToHash({ name: "terms" });
  const termsExternal = /^https?:\/\//i.test(termsHref);
  const copy = checkoutCopy(locale);
  const timingCopy = deliveryTimingCopy(locale);
  const summaryLines = calculation?.items.length
    ? calculation.items.map((line) => ({
        id: line.item_id,
        title: line.title,
        quantity: line.quantity,
        totalMinor: line.line_total_minor,
      }))
    : lines.map((line) => ({
        id: line.itemId,
        title: line.title,
        quantity: line.quantity,
        totalMinor: line.quantity * line.unitPriceMinor,
      }));
  const itemCount = summaryLines.reduce((sum, line) => sum + line.quantity, 0);
  const checkoutTotal = calculation?.total_minor ?? total;
  const deliverySubtotal = calculation?.subtotal_minor ?? subtotal;
  const deliveryMinimumReady = !deliverySelected || deliverySubtotal >= deliveryMinimumOrderMinor;
  const fulfillmentAvailable = deliverySelected ? deliveryEnabled : pickupEnabled;
  const addressReady = !deliverySelected || Boolean(draft.street.trim() && draft.houseNumber.trim());
  const pickupTimeReady = deliverySelected || (pickupEnabled && Boolean(draft.pickupAt));
  const pickupLocationReady = deliverySelected || Boolean(pickupLocation && pickupLocation.pickup_open !== false);
  const deliveryTimeReady = !deliverySelected || !deliveryTimingEnabled || Boolean(deliverySlots?.asap);
  const canSubmit = checkoutOpen && !submitting && fulfillmentAvailable && deliveryMinimumReady && addressReady && locationVerified && pickupLocationReady && pickupTimeReady && deliveryTimeReady && termsAccepted;
  const checkoutHint = !checkoutOpen
    ? checkoutClosedLabel
    : !fulfillmentAvailable
      ? deliveryUnavailableText(locale, pickupEnabled)
    : !deliveryMinimumReady
      ? deliveryMinimumText(locale, deliveryMinimumOrderMinor, deliverySubtotal)
      : !addressReady
      ? copy.nextAddress
      : !pickupLocationReady
        ? pickupLocation ? copy.pickupLocationClosed : copy.pickupLocationsLoading
      : !pickupTimeReady
        ? copy.nextPickupTime
        : !deliveryTimeReady
          ? copy.nextDeliveryTime
          : !locationVerified
            ? copy.nextLocation
            : !termsAccepted
              ? copy.nextTerms
              : copy.readyToOrder;
  if (!lines.length) return <div className="state">{t(locale, "emptyCart")}</div>;
  return (
    <div className="page narrow checkout-page">
      <div className="checkout-heading">
        <div>
          <span className="eyebrow">Tako Lako</span>
          <h1>{t(locale, "checkout")}</h1>
        </div>
        <span className="checkout-item-count">{itemCount} {checkoutItemsLabel(itemCount, locale)}</span>
      </div>
      <details className="checkout-order-summary">
        <summary>
          <span><strong>{copy.yourOrder}</strong><small>{summaryLines.length} {checkoutPositionsLabel(summaryLines.length, locale)}</small></span>
          <strong>{money(checkoutTotal)}</strong>
        </summary>
        <div className="checkout-order-lines">
          {summaryLines.map((line) => (
            <div key={line.id}><span><b>{line.quantity}×</b> {line.title}</span><strong>{money(line.totalMinor)}</strong></div>
          ))}
          <a href="#/cart">{copy.editCart}</a>
        </div>
      </details>
      {!deliveryMinimumReady && (
        <p className="checkout-minimum-note" role="status">
          {deliveryMinimumText(locale, deliveryMinimumOrderMinor, deliverySubtotal)}
        </p>
      )}
      <div className="form checkout-section checkout-primary-section checkout-stage">
        <div className="checkout-stage-title"><span>1</span><div><strong>{copy.receivingStep}</strong><small>{copy.receivingStepHint}</small></div></div>
        <div className="fulfillment-selector">
          <span>{copy.fulfillmentTitle}</span>
          <div>
            {deliveryEnabled && <button type="button" className={deliverySelected ? "active" : ""} onClick={() => onFulfillmentType("delivery")}>
              <strong>{copy.deliveryTitle}</strong>
              <small>{copy.deliveryDescription}</small>
            </button>}
            <button type="button" className={!deliverySelected ? "active" : ""} disabled={!pickupEnabled} onClick={() => onFulfillmentType("pickup")}>
              <strong>{copy.pickupTitle}</strong>
              <small>{copy.pickupDescription}</small>
            </button>
          </div>
          {!deliveryEnabled && <p role="status">{deliveryUnavailableText(locale, pickupEnabled)}</p>}
          {!deliverySelected && deliveryEnabled && <p>{copy.pickupSelected}</p>}
        </div>
        {deliverySelected && deliveryEnabled && (
          <>
            <div className="address-grid main-address-grid">
              <label>
                <span>{t(locale, "street")}</span>
                <input value={draft.street} maxLength={90} autoComplete="street-address" onChange={(event) => onDraft({ street: event.target.value })} />
              </label>
              <label>
                <span>{t(locale, "houseNumber")}</span>
                <input value={draft.houseNumber} maxLength={16} autoComplete="address-line2" onChange={(event) => onDraft({ houseNumber: event.target.value })} />
              </label>
            </div>
            <div className="address-grid details-address-grid">
              <label>
                <span>{t(locale, "entrance")}</span>
                <input value={draft.entrance} maxLength={24} inputMode="text" onChange={(event) => onDraft({ entrance: event.target.value })} />
              </label>
              <small className="entrance-note">{copy.entranceDeliveryNote}</small>
            </div>
          </>
        )}
        {deliverySelected && deliveryEnabled && deliveryTimingEnabled && (
          <section className="delivery-timing" aria-label={timingCopy.title}>
            <div className="delivery-timing-head"><strong>{timingCopy.title}</strong></div>
            <strong>{timingCopy.asap}</strong>
            <div className="delivery-timing-summary has-queue">
              {deliverySlots?.asap && <strong>{deliveryQueuePositionText(deliverySlots.asap.queue_position, locale, true)}</strong>}
              <small>{deliverySlots && !deliverySlots.asap ? timingCopy.noTimes : timingCopy.kitchenSetsTime}</small>
            </div>
          </section>
        )}
        {!deliverySelected && (
          <section className="pickup-checkout" aria-label={copy.pickupTitle}>
            <div className="pickup-location-picker">
              {pickupLocation ? <>
                <strong>{reservationLocationName(pickupLocation.code, locale, pickupLocation.name)}</strong>
                <p>{pickupLocation.address}</p>
                <a href={locationMapURL(pickupLocation.address)} target="_blank" rel="noreferrer">{copy.openMap}</a>
              </> : <p>{copy.pickupLocationsLoading}</p>}
            </div>
            <div className="pickup-time-picker">
              <strong>{copy.pickupTimeTitle}</strong>
              <p>{copy.pickupTimeHint}</p>
              {!pickupEnabled || pickupLocation?.pickup_open === false ? (
                <div className="notice error">{pickupEnabled ? copy.pickupLocationClosed : copy.pickupDisabled}</div>
              ) : pickupSlots?.slots.length ? (
                <div className="pickup-slots">
                  {pickupSlots.slots.map((slot, index) => (
                    <button
                      type="button"
                      key={slot.pickup_at}
                      className={draft.pickupAt === slot.pickup_at ? "active" : ""}
                      onClick={() => onDraft({ pickupAt: slot.pickup_at })}
                    >
                      {index === 0 && <small>{copy.nearest}</small>}
                      <strong>{slot.label}</strong>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="pickup-slots-loading">{pickupSlots ? copy.noPickupSlots : copy.loadingPickupSlots}</div>
              )}
            </div>
          </section>
        )}
        <label className="checkout-comment">
          <span>{t(locale, "comment")}</span>
          <textarea value={draft.comment} maxLength={300} placeholder={copy.commentPlaceholder} onChange={(event) => onDraft({ comment: event.target.value })} />
        </label>
      </div>
      <section className="checkout-section checkout-payment-section checkout-stage">
        <div className="checkout-stage-title"><span>2</span><div><strong>{copy.paymentTitle}</strong><small>{copy.paymentStepHint}</small></div></div>
        <div className="payment-selector">
          <div>
          {paymentMethods.map((method) => (
            <button
              key={method}
              className={paymentMethod === method ? "active" : ""}
              type="button"
              onClick={() => onPaymentMethod(method)}
            >
              <strong>{paymentMethodTitle(method, locale)}</strong>
              <small>{paymentMethodDescription(method, fulfillmentType, locale)}</small>
            </button>
          ))}
          <button
            className="payment-coming-soon"
            type="button"
            aria-disabled="true"
          >
            <span className="payment-coming-soon-head">
              <strong>{copy.cardTitle}</strong>
              <span>{copy.comingSoon}</span>
            </span>
            <small>{copy.cardDescription}</small>
          </button>
          </div>
          {paymentMethod === "crypto" && (
            <p>{copy.cryptoNotice}</p>
          )}
        </div>
      </section>
      <section className="checkout-section checkout-confirm-section checkout-stage">
        <div className="checkout-stage-title"><span>3</span><div><strong>{copy.confirmStep}</strong><small>{copy.confirmStepHint}</small></div></div>
        {locationRequired && (
          <div className={locationVerified ? "required-checks verified" : "required-checks"}>
            <div className="required-checks-head">
              <strong>{copy.requiredSteps}</strong>
              <span>{locationVerified ? copy.ready : copy.required}</span>
            </div>
            <div className={`cash-location ${cashLocation?.status === "VERIFIED" ? "verified" : cashLocation?.status === "REJECTED" || cashLocation?.status === "EXPIRED" ? "rejected" : ""}`}>
              {!showLocationHelp && <div>
                <Icon name="location" size={18} />
                <div>
                  <strong>{persistentCityEnabled && !locationBotRequested && (!cashLocation || cashLocation.status === "PENDING") ? copy.locationDefaultTitle : cashLocationTitle(cashLocation, locale)}</strong>
                  <p aria-live="polite">{persistentCityEnabled && locationFallback ? cityLocationHelpCopy(locale).messages[locationFallback]
                    : persistentCityEnabled && !locationBotRequested && (!cashLocation || cashLocation.status === "PENDING")
                    ? cityLocationCopy(locale).description
                    : cashLocationText(cashLocation, cashLocationRadiusMeters, locale, fulfillmentType)}</p>
                </div>
              </div>}
              {showLocationHelp && <CityLocationHelp locale={locale} onConfirm={onConfirmCashLocation} busy={locationLoading} failure={locationFallback} />}
              {!showLocationHelp && <button data-location-confirm className="primary full" type="button" onClick={() => void onConfirmCashLocation()} disabled={locationLoading}>
                {locationLoading ? copy.checkingLocation : cashLocation?.status === "VERIFIED" ? copy.updateLocation : copy.confirmLocation}
              </button>}
              {persistentCityEnabled && locationFallback && locationFallback !== "outside" && locationFallback !== "denied" && <button className="secondary full" type="button" disabled={locationLoading} onClick={() => void onOpenLocationBot()}>{cityLocationCopy(locale).bot}</button>}
            </div>
          </div>
        )}
        {deliverySelected && deliveryEnabled && deliveryTimingEnabled && deliverySlots?.asap?.queue_position && (
          <div className="delivery-timing-final">
            <span>{timingCopy.queue}</span>
            <strong>№{deliverySlots.asap.queue_position}</strong>
          </div>
        )}
        <Totals subtotal={calculation?.subtotal_minor ?? subtotal} total={checkoutTotal} locale={locale} />
        <label className="terms-check">
          <input type="checkbox" checked={termsAccepted} onChange={(event) => onTermsAccepted(event.target.checked)} />
          <span>
            {t(locale, "acceptTerms")}{" "}
            <a href={termsHref} target={termsExternal ? "_blank" : undefined} rel={termsExternal ? "noreferrer" : undefined}>
              {t(locale, "terms")}
            </a>
          </span>
        </label>
      </section>
      <div className={checkoutHint === copy.readyToOrder ? "checkout-action-bar is-ready" : "checkout-action-bar"}>
        <div><small aria-live="polite">{checkoutHint}</small><strong>{money(checkoutTotal)}</strong></div>
        <button className="primary" disabled={!canSubmit} onClick={onSubmit}>
          {submitting ? "..." : !deliverySelected && draft.pickupAt ? `${copy.placePickupOrder} ${formatPickupTime(draft.pickupAt)}` : paymentMethod === "crypto" ? copy.placeCryptoTestOrder : t(locale, "placeOrder")}
        </button>
      </div>
    </div>
  );
}

function deliveryTimingCopy(locale: Locale) {
  return {
    ru: {
      title: "Когда доставить?",
      asap: "Как можно скорее",
      asapHint: "в порядке очереди",
      scheduled: "Ко времени",
      scheduledHint: "свободный интервал",
      queue: "Очередь кухни",
      availableTimes: "Свободное время",
      loadingTimes: "Загружаем время…",
      noTimes: "Сегодня свободного времени больше нет",
      kitchenSetsTime: "После оформления кухня назначит время готовности и сообщит вам.",
    },
    sr: {
      title: "Kada želite dostavu?",
      asap: "Što pre",
      asapHint: "po redosledu",
      scheduled: "Do vremena",
      scheduledHint: "slobodan termin",
      queue: "Red u kuhinji",
      availableTimes: "Slobodno vreme",
      loadingTimes: "Učitavamo termine…",
      noTimes: "Danas više nema slobodnih termina",
      kitchenSetsTime: "Nakon poručivanja kuhinja će odrediti vreme pripreme i obavestiti vas.",
    },
    en: {
      title: "When should we deliver?",
      asap: "As soon as possible",
      asapHint: "in queue order",
      scheduled: "By a time",
      scheduledHint: "available slot",
      queue: "Kitchen queue",
      availableTimes: "Available times",
      loadingTimes: "Loading times…",
      noTimes: "There are no available times left today",
      kitchenSetsTime: "After checkout, the kitchen will set the preparation time and let you know.",
    },
  }[locale];
}

function checkoutCopy(locale: Locale) {
  const copy = {
    ru: {
      yourOrder: "Ваш заказ",
      editCart: "Изменить корзину",
      receivingStep: "Получение",
      receivingStepHint: "способ, адрес и время",
      paymentStepHint: "выберите один вариант",
      confirmStep: "Подтверждение",
      confirmStepHint: "геолокация и итог",
      commentPlaceholder: "Например: позвоните за 5 минут",
      nextAddress: "Заполните улицу и номер",
      nextLocation: "Следующий шаг: геолокация",
      nextPickupTime: "Выберите время самовывоза",
      nextDeliveryTime: "Выберите желаемое время",
      nextTerms: "Примите условия",
      readyToOrder: "Всё готово",
      fulfillmentTitle: "Как получить заказ",
      deliveryTitle: "Доставка",
      deliveryDescription: "курьер привезёт к подъезду",
      entranceDeliveryNote: "Доставка до подъезда — пожалуйста, встретьте курьера у входа.",
      pickupTitle: "Самовывоз",
      pickupDescription: "забрать в ресторане",
      pickupSelected: "Приготовим заказ к выбранному времени. Курьер этот заказ не получает.",
      pickupPlaceTitle: "Самовывоз из Tako Lako",
      pickupLocationsLoading: "Загружаем адреса…",
      pickupLocationClosed: "Самовывоз временно закрыт",
      openMap: "Карта",
      pickupTimeTitle: "Когда вы заберёте заказ?",
      pickupTimeHint: "Выберите точное время — приготовим блюда непосредственно перед вашим приходом.",
      pickupDisabled: "Самовывоз временно недоступен",
      nearest: "Ближайшее",
      noPickupSlots: "Сегодня свободных времён больше нет",
      loadingPickupSlots: "Загружаем свободное время…",
      pickupTimeRequired: "Выберите время самовывоза",
      placePickupOrder: "ОФОРМИТЬ НА",
      paymentTitle: "Способ оплаты",
      cardTitle: "Банковской картой",
      cardDescription: "Visa · Mastercard · DinaCard",
      comingSoon: "Скоро",
      cryptoNotice: "Тестовый режим: реальная крипта не списывается. Заказ создаётся как оплаченный, чтобы проверить flow кухни, курьера и админки.",
      requiredSteps: "Обязательные шаги",
      ready: "готово",
      required: "обязательно",
      checkingLocation: "Проверяем геолокацию…",
      updateLocation: "Обновить геолокацию",
      confirmLocation: "Подтвердить, что я в Нови-Саде",
      placeCryptoTestOrder: "ОПЛАТИТЬ TEST CRYPTO",
      addressPartEntrance: "подъезд",
      cashTitle: "Наличными",
      cryptoDescription: "sandbox · без реальных денег",
      cashPickupDescription: "при получении в ресторане",
      cashDeliveryDescription: "курьеру при получении",
      cashLocationRequired: "Для оплаты наличными подтвердите местоположение",
      locationVerifiedTitle: "Местоположение подтверждено",
      locationPendingTitle: "Ожидаем геолокацию",
      locationRejectedTitle: "Местоположение не подтверждено",
      locationExpiredTitle: "Проверка истекла",
      locationDefaultTitle: "Проверим зону доставки",
      locationVerifiedText: "Для cash всё готово",
      locationDistance: (distance: string) => ` · ${distance} от ресторана`,
      locationPendingText: "Открылся бот? Нажмите там кнопку геолокации. Если кнопки нет — отправьте /share.",
      locationExpiredText: "Повторите проверку перед оформлением заказа.",
      locationOutsideText: (distance: string) => `Оплата наличными доступна в радиусе ${distance} от ресторана.`,
      locationInaccurateText: "Геолокация неточная. Повторите проверку у окна или на улице.",
      locationNotConfiguredText: "Оплата наличными временно недоступна: ресторан ещё не настроил точку.",
      locationDefaultText: "Убедимся, что вы в Нови-Саде и сможем привезти заказ. Точные координаты не сохраняем.",
    },
    sr: {
      yourOrder: "Vaša porudžbina",
      editCart: "Izmeni korpu",
      receivingStep: "Preuzimanje",
      receivingStepHint: "način, adresa i vreme",
      paymentStepHint: "izaberite jednu opciju",
      confirmStep: "Potvrda",
      confirmStepHint: "lokacija i iznos",
      commentPlaceholder: "Na primer: pozovite 5 minuta ranije",
      nextAddress: "Unesite ulicu i broj",
      nextLocation: "Sledeće: potvrdite lokaciju",
      nextPickupTime: "Izaberite vreme preuzimanja",
      nextDeliveryTime: "Izaberite željeno vreme",
      nextTerms: "Prihvatite uslove",
      readyToOrder: "Sve je spremno",
      fulfillmentTitle: "Kako želite da preuzmete porudžbinu",
      deliveryTitle: "Dostava",
      deliveryDescription: "kurir donosi do ulaza",
      entranceDeliveryNote: "Dostava je do ulaza — molimo vas da sačekate kurira ispred.",
      pickupTitle: "Lično preuzimanje",
      pickupDescription: "preuzimanje u restoranu",
      pickupSelected: "Porudžbinu pripremamo za izabrano vreme. Kurir ne dobija ovu porudžbinu.",
      pickupPlaceTitle: "Preuzimanje u Tako Lako",
      pickupLocationsLoading: "Učitavamo adrese…",
      pickupLocationClosed: "Preuzimanje je privremeno zatvoreno",
      openMap: "Mapa",
      pickupTimeTitle: "Kada preuzimate porudžbinu?",
      pickupTimeHint: "Izaberite tačno vreme — jela pripremamo neposredno pre dolaska.",
      pickupDisabled: "Lično preuzimanje trenutno nije dostupno",
      nearest: "Najranije",
      noPickupSlots: "Danas više nema slobodnih termina",
      loadingPickupSlots: "Učitavamo slobodne termine…",
      pickupTimeRequired: "Izaberite vreme preuzimanja",
      placePickupOrder: "NARUČI ZA",
      paymentTitle: "Način plaćanja",
      cardTitle: "Platna kartica",
      cardDescription: "Visa · Mastercard · DinaCard",
      comingSoon: "Uskoro",
      cryptoNotice: "Test režim: prava kripto uplata se ne naplaćuje. Porudžbina se kreira kao plaćena radi provere toka kuhinje, kurira i admina.",
      requiredSteps: "Obavezni koraci",
      ready: "spremno",
      required: "obavezno",
      checkingLocation: "Proveravamo geolokaciju…",
      updateLocation: "Ažuriraj geolokaciju",
      confirmLocation: "Potvrdi da sam u Novom Sadu",
      placeCryptoTestOrder: "PLATI TEST CRYPTO",
      addressPartEntrance: "ulaz",
      cashTitle: "Gotovina",
      cryptoDescription: "sandbox · bez pravog plaćanja",
      cashPickupDescription: "pri preuzimanju u restoranu",
      cashDeliveryDescription: "kuriru pri dostavi",
      cashLocationRequired: "Za plaćanje gotovinom potvrdite lokaciju",
      locationVerifiedTitle: "Lokacija je potvrđena",
      locationPendingTitle: "Čekamo geolokaciju",
      locationRejectedTitle: "Lokacija nije potvrđena",
      locationExpiredTitle: "Provera je istekla",
      locationDefaultTitle: "Provera zone dostave",
      locationVerifiedText: "Za gotovinu je sve spremno",
      locationDistance: (distance: string) => ` · ${distance} od restorana`,
      locationPendingText: "Bot se otvorio? Pritisnite tamo dugme za geolokaciju. Ako dugmeta nema, pošaljite /share.",
      locationExpiredText: "Ponovite proveru pre slanja porudžbine.",
      locationOutsideText: (distance: string) => `Plaćanje gotovinom je dostupno u krugu od ${distance} od restorana.`,
      locationInaccurateText: "Geolokacija nije dovoljno precizna. Ponovite proveru pored prozora ili napolju.",
      locationNotConfiguredText: "Plaćanje gotovinom trenutno nije dostupno: restoran još nije podesio lokaciju.",
      locationDefaultText: "Proverićemo da ste u Novom Sadu i da možemo da dostavimo porudžbinu. Tačne koordinate ne čuvamo.",
    },
    en: {
      yourOrder: "Your order",
      editCart: "Edit cart",
      receivingStep: "Receiving",
      receivingStepHint: "method, address and time",
      paymentStepHint: "choose one option",
      confirmStep: "Confirmation",
      confirmStepHint: "location and total",
      commentPlaceholder: "For example: call 5 minutes before",
      nextAddress: "Enter the street and house number",
      nextLocation: "Next: confirm location",
      nextPickupTime: "Choose a pickup time",
      nextDeliveryTime: "Choose a preferred time",
      nextTerms: "Accept the terms",
      readyToOrder: "Ready to order",
      fulfillmentTitle: "How to receive the order",
      deliveryTitle: "Delivery",
      deliveryDescription: "courier delivers to the entrance",
      entranceDeliveryNote: "Delivery is to the building entrance — please meet the courier outside.",
      pickupTitle: "Pickup",
      pickupDescription: "collect at the restaurant",
      pickupSelected: "We prepare the order for your selected time. The courier will not receive it.",
      pickupPlaceTitle: "Pickup from Tako Lako",
      pickupLocationsLoading: "Loading addresses…",
      pickupLocationClosed: "Pickup temporarily closed",
      openMap: "Map",
      pickupTimeTitle: "When will you collect the order?",
      pickupTimeHint: "Choose an exact time — we prepare the food shortly before you arrive.",
      pickupDisabled: "Pickup is temporarily unavailable",
      nearest: "Earliest",
      noPickupSlots: "There are no pickup times left today",
      loadingPickupSlots: "Loading available times…",
      pickupTimeRequired: "Choose a pickup time",
      placePickupOrder: "ORDER FOR",
      paymentTitle: "Payment method",
      cardTitle: "Bank card",
      cardDescription: "Visa · Mastercard · DinaCard",
      comingSoon: "Soon",
      cryptoNotice: "Test mode: no real crypto is charged. The order is created as paid to test the kitchen, courier and admin flow.",
      requiredSteps: "Required steps",
      ready: "ready",
      required: "required",
      checkingLocation: "Checking geolocation…",
      updateLocation: "Update geolocation",
      confirmLocation: "Confirm I’m in Novi Sad",
      placeCryptoTestOrder: "PAY TEST CRYPTO",
      addressPartEntrance: "entrance",
      cashTitle: "Cash",
      cryptoDescription: "sandbox · no real payment",
      cashPickupDescription: "at pickup in the restaurant",
      cashDeliveryDescription: "to the courier on delivery",
      cashLocationRequired: "Confirm your location for cash payment",
      locationVerifiedTitle: "Location confirmed",
      locationPendingTitle: "Waiting for geolocation",
      locationRejectedTitle: "Location not confirmed",
      locationExpiredTitle: "Verification expired",
      locationDefaultTitle: "Check delivery area",
      locationVerifiedText: "Cash payment is ready",
      locationDistance: (distance: string) => ` · ${distance} from the restaurant`,
      locationPendingText: "Bot opened? Press the geolocation button there. If there is no button, send /share.",
      locationExpiredText: "Repeat verification before placing the order.",
      locationOutsideText: (distance: string) => `Cash payment is available within ${distance} of the restaurant.`,
      locationInaccurateText: "Geolocation is not accurate enough. Repeat the check near a window or outside.",
      locationNotConfiguredText: "Cash payment is temporarily unavailable: the restaurant location is not configured yet.",
      locationDefaultText: "We’ll check that you’re in Novi Sad and that we can deliver your order. We don’t store your exact coordinates.",
    },
  } satisfies Record<Locale, Record<string, string | ((value: string) => string)>>;
  return copy[locale] as typeof copy.ru;
}

function checkoutItemsLabel(count: number, locale: Locale): string {
  if (locale === "en") return count === 1 ? "item" : "items";
  if (locale === "sr") return count === 1 ? "stavka" : "stavki";
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "товар";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "товара";
  return "товаров";
}

function checkoutPositionsLabel(count: number, locale: Locale): string {
  if (locale === "en") return count === 1 ? "position" : "positions";
  if (locale === "sr") return count === 1 ? "pozicija" : "pozicije";
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "позиция";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "позиции";
  return "позиций";
}

function cryptoConfirmText(locale: Locale, totalMinor: number): string {
  const amount = money(totalMinor);
  if (locale === "sr") return `Test crypto plaćanje ${amount} biće odmah označeno kao PAID. Pravi novac se ne naplaćuje.`;
  if (locale === "en") return `Test crypto payment ${amount} will be marked as PAID immediately. No real money is charged.`;
  return `Тестовая crypto-оплата ${amount} будет сразу отмечена как PAID. Реальные деньги не списываются.`;
}

function cryptoConfirmTitle(locale: Locale): string {
  if (locale === "sr") return "Crypto demo";
  if (locale === "en") return "Crypto demo";
  return "Crypto demo";
}

function cryptoConfirmButton(locale: Locale): string {
  if (locale === "sr") return "Nastavi";
  if (locale === "en") return "Continue";
  return "Продолжить";
}

function cryptoCancelButton(locale: Locale): string {
  if (locale === "sr") return "Otkaži";
  if (locale === "en") return "Cancel";
  return "Отмена";
}

function buildCheckoutAddress(draft: CheckoutDraft, locale: Locale): string {
  const copy = checkoutCopy(locale);
  const main = [draft.street.trim(), draft.houseNumber.trim()].filter(Boolean).join(" ");
  const details = [
    addressPart(copy.addressPartEntrance, draft.entrance),
  ].filter(Boolean);
  return [main, ...details].filter(Boolean).join(", ");
}

function addressPart(label: string, value: string): string {
  const trimmed = value.trim();
  return trimmed ? `${label} ${trimmed}` : "";
}

function cashLocationTitle(challenge: CashLocationChallenge | null, locale: Locale): string {
  const copy = checkoutCopy(locale);
  switch (challenge?.status) {
    case "VERIFIED":
      return copy.locationVerifiedTitle;
    case "PENDING":
      return copy.locationPendingTitle;
    case "REJECTED":
      return copy.locationRejectedTitle;
    case "EXPIRED":
      return copy.locationExpiredTitle;
    default:
      return copy.locationDefaultTitle;
  }
}

function cashLocationText(challenge: CashLocationChallenge | null, radiusMeters: number, locale: Locale, fulfillmentType: FulfillmentType): string {
  const copy = checkoutCopy(locale);
  if (challenge?.status === "VERIFIED") {
    const distance = typeof challenge.distance_meters === "number" ? copy.locationDistance(formatDistance(challenge.distance_meters, locale)) : "";
    return `${copy.locationVerifiedText}${distance}`;
  }
  if (challenge?.status === "PENDING") return copy.locationPendingText;
  if (challenge?.status === "EXPIRED") return copy.locationExpiredText;
  if (challenge?.rejection_reason === "OUTSIDE_CASH_AREA") return copy.locationOutsideText(formatDistance(radiusMeters, locale));
  if (challenge?.rejection_reason === "LOCATION_INACCURATE" || challenge?.rejection_reason === "LOCATION_ACCURACY_MISSING") return copy.locationInaccurateText;
  if (challenge?.rejection_reason === "LOCATION_NOT_CONFIGURED") return copy.locationNotConfiguredText;
  if (fulfillmentType === "pickup") {
    if (locale === "sr") return "Za plaćanje gotovinom Telegram potvrđuje da se nalazite u Novom Sadu. Tačne koordinate se ne čuvaju.";
    if (locale === "en") return "For cash payment, Telegram confirms that you are in Novi Sad. Exact coordinates are not stored.";
    return "Для оплаты наличными Telegram подтвердит, что вы находитесь в Нови Саде. Точные координаты не сохраняются.";
  }
  return copy.locationDefaultText;
}

function formatDistance(meters: number, locale: Locale): string {
  const kilometers = (meters / 1000).toLocaleString(locale === "en" ? "en-GB" : locale === "sr" ? "sr-Latn-RS" : "ru-RU", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  if (meters >= 1000) return `${kilometers} ${locale === "ru" ? "км" : "km"}`;
  return `${meters} ${locale === "ru" ? "м" : "m"}`;
}

function Countdown({ value, locale }: { value?: string; locale: Locale }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <>{timeLeft(value, locale)}</>;
}

function timeLeft(value: string | undefined, locale: Locale): string {
  if (!value) return clientCopy(locale).fewMinutes;
  const seconds = Math.max(0, Math.floor((new Date(value).getTime() - Date.now()) / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function timeHHMM(value: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function checkoutClosedText(runtime: Runtime | undefined, locale: Locale, location?: RestaurantLocation): string {
  if (location && isLocationDayOff(runtime)) return locationDayOffTitle(location, locale);
  const openTime = runtime?.order_open_time;
  const cutoffTime = runtime?.order_cutoff_time;
  if (runtime?.reason !== "schedule_closed" || !openTime || !cutoffTime) {
    return t(locale, "checkoutClosed");
  }
  if (locale === "sr") return `Porudžbine možete napraviti od ${openTime} do ${cutoffTime}`;
  if (locale === "en") return `Orders can be placed from ${openTime} to ${cutoffTime}`;
  return `Заказать можно с ${openTime} до ${cutoffTime}`;
}

function deliveryUnavailableText(locale: Locale, pickupEnabled: boolean): string {
  if (locale === "en") return pickupEnabled ? "Delivery is temporarily unavailable. You can choose pickup." : "Delivery and pickup are temporarily unavailable.";
  if (locale === "sr") return pickupEnabled ? "Dostava je trenutno nedostupna. Možete izabrati lično preuzimanje." : "Dostava i lično preuzimanje trenutno nisu dostupni.";
  return pickupEnabled ? "Доставка временно недоступна. Можно оформить самовывоз." : "Доставка и самовывоз временно недоступны.";
}

function additionBlockedText(order: Order, locale: Locale): string {
  const copy = clientCopy(locale);
  switch (order.add_items_reason) {
    case "already_added":
      return copy.additionalAlreadyAdded;
    case "time_expired":
      return order.fulfillment_type === "pickup" ? copy.pickupPreparationStarted : copy.additionExpired;
    case "manual_day_off":
      return copy.ordersClosed;
    case "schedule_closed":
      return copy.orderingEnded;
    case "payment_method":
      return copy.cashOnly;
    case "status":
      return copy.orderProgressed;
    default:
      return order.can_add_items ? "" : copy.additionNotAllowed;
  }
}

function OrderScreen({ order, locale, onAdd }: { order?: Order; locale: Locale; onAdd: () => void }) {
  const copy = clientCopy(locale);
  if (!order) return <div className="state">{copy.orderLoading}</div>;
  return (
    <div className="page narrow order-page">
      <div className="order-status">
        <Icon name="check" size={22} />
        <div>
          <h1>#{order.public_number}</h1>
          <p>{localizedStatus(order, locale)}</p>
        </div>
      </div>
      {order.fulfillment_type === "delivery" && order.fulfillment_status === "NEW" && (
        <div className="notice delivery-order-timing">
          {order.estimated_ready_at ? (
            <>
              <strong>{locale === "en" ? "The kitchen expects the order to be ready around " : locale === "sr" ? "Kuhinja očekuje da će porudžbina biti spremna oko " : "Кухня планирует закончить примерно к "}{formatPickupTime(order.estimated_ready_at)}</strong>
              <small>{locale === "en" ? "The time is approximate and may change." : locale === "sr" ? "Vreme je okvirno i može se promeniti." : "Время примерное и может измениться."}</small>
            </>
          ) : order.delivery_time_mode === "SCHEDULED" && (order.delivery_requested_at || order.delivery_target_at) ? (
            <>
              <strong>{locale === "en" ? "Delivery requested around " : locale === "sr" ? "Željena dostava oko " : "Доставка ориентировочно к "}{formatPickupTime(order.delivery_requested_at || order.delivery_target_at)}</strong>
              <small>{locale === "en" ? "The kitchen will confirm the preparation time separately." : locale === "sr" ? "Kuhinja će posebno potvrditi vreme pripreme." : "Кухня отдельно сообщит время готовности."}</small>
            </>
          ) : (order.kitchen_queue_position || 0) > 0 ? (
            <>
              <strong>{deliveryQueuePositionText(order.kitchen_queue_position || 1, locale, false)}</strong>
              <small>{deliveryTimingCopy(locale).kitchenSetsTime}</small>
            </>
          ) : (
            <>
              <strong>{locale === "en" ? "The order was sent to the kitchen immediately" : locale === "sr" ? "Porudžbina je odmah poslata kuhinji" : "Заказ сразу передан кухне"}</strong>
              <small>{locale === "en" ? "The kitchen will soon share an approximate preparation time." : locale === "sr" ? "Kuhinja će uskoro javiti okvirno vreme pripreme." : "Кухня скоро сообщит примерное время готовности."}</small>
            </>
          )}
        </div>
      )}
      {order.fulfillment_status === "NEW" && (
        <div className={order.can_add_items ? "add-order-cta" : "add-order-cta disabled"}>
          <div>
            <strong>{order.can_add_items ? copy.forgotSomething : copy.additionUnavailable}</strong>
            <span>{order.can_add_items ? <>{copy.canAddFor} <Countdown value={order.add_items_until} locale={locale} /></> : additionBlockedText(order, locale)}</span>
          </div>
          <button className="primary" type="button" disabled={!order.can_add_items} onClick={onAdd}>
            {copy.add}
          </button>
        </div>
      )}
      <div className="list">
        {order.items.map((item) => (
          <div className={item.addition_id ? "line added-line" : "line"} key={`${item.menu_item_id}-${item.addition_id || "base"}`}>
            <div>
              <strong>{item.quantity} × {item.snapshot_title}</strong>
              <span>{money(item.line_total_minor)}</span>
              {item.addition_id && <span className="addition-chip">{item.addition_created_at ? copy.addedAt(timeHHMM(item.addition_created_at)) : copy.added}</span>}
            </div>
          </div>
        ))}
      </div>
      <Totals subtotal={order.subtotal_minor} total={order.total_minor} locale={locale} />
      <div className="panel-list">
        <div className="split"><span>{copy.receiving}</span><strong>{fulfillmentText(order, locale)}</strong></div>
        {order.fulfillment_type === "pickup" && <div className="split"><span>{copy.pickupAt}</span><strong>{formatPickupTime(order.pickup_at)}</strong></div>}
        {order.fulfillment_type === "pickup" && order.pickup_address && <div className="split"><span>{copy.address}</span><strong>{order.pickup_address}</strong></div>}
        <div className="split"><span>{copy.payment}</span><strong>{paymentStatusLabel(order, locale)}</strong></div>
      </div>
      <button className="secondary full" onClick={() => navigate({ name: "support" })}>{t(locale, "support")}</button>
    </div>
  );
}

function deliveryQueuePositionText(position: number, locale: Locale, projected: boolean) {
  const safePosition = Math.max(1, Math.round(position));
  if (locale === "en") return `Your order ${projected ? "will be" : "is"} No. ${safePosition} in the queue`;
  if (locale === "sr") return `Vaša porudžbina ${projected ? "će biti" : "je"} broj ${safePosition} u redu`;
  return `Ваш заказ ${projected ? "будет " : ""}в очереди №${safePosition}`;
}

function Orders({
  orders,
  page,
  locale,
  onLoadMore,
}: {
  orders: OrderSummary[];
  page: Pick<OrderSummaryPage, "limit" | "offset" | "has_more">;
  locale: Locale;
  onLoadMore(): Promise<void>;
}) {
  const copy = clientCopy(locale);
  if (!orders.length) return <div className="state">{copy.historyEmpty}</div>;
  return (
    <div className="page narrow">
      <h1>{t(locale, "orders")}</h1>
      <div className="list">
        {orders.map((order) => (
          <button className="history-line" key={order.id} onClick={() => navigate({ name: "order", id: order.id })}>
            <Icon name="receipt" size={20} />
            <span>#{order.public_number}<small>{fulfillmentText(order, locale)} · {localizedStatus(order, locale)}</small></span>
            <strong>{money(order.total_minor)}</strong>
            <Icon name="chevron-right" size={18} />
          </button>
        ))}
      </div>
      {page.has_more && <button className="secondary full" type="button" onClick={() => void onLoadMore()}>{copy.showMore}</button>}
    </div>
  );
}

function Support({ support, locale }: { support: string; locale: Locale }) {
  const handle = support.trim().replace(/^@+/, "") || "Tako_Lako_N";
  const supportCopy: Record<Locale, { title: string; intro: string; telegram: string; stepsTitle: string; steps: string[]; note: string }> = {
    ru: {
      title: "Поддержка",
      intro: "По заказу, адресу, оплате или отмене — пишите в Telegram. Так быстрее всего найти заказ и ответить.",
      telegram: "Написать в поддержку",
      stepsTitle: "Что написать",
      steps: ["номер заказа, если он уже есть", "что случилось: адрес, оплата, отмена или ошибка", "фото/скриншот, если это поможет"],
      note: "Если заказ активен, не создавайте новый — сначала напишите нам.",
    },
    sr: {
      title: "Podrška",
      intro: "Za porudžbinu, adresu, plaćanje ili otkazivanje pišite nam u Telegram. Tako najbrže nalazimo porudžbinu.",
      telegram: "Piši podršci",
      stepsTitle: "Šta poslati",
      steps: ["broj porudžbine, ako ga imate", "šta se desilo: adresa, plaćanje, otkazivanje ili greška", "foto/screenshot ako pomaže"],
      note: "Ako je porudžbina aktivna, ne pravite novu — prvo nam pišite.",
    },
    en: {
      title: "Support",
      intro: "For order, address, payment or cancellation questions, message us in Telegram. It is the fastest way to find the order.",
      telegram: "Message support",
      stepsTitle: "What to send",
      steps: ["order number, if you already have one", "what happened: address, payment, cancellation or app error", "photo/screenshot if useful"],
      note: "If an order is active, do not create another one — message us first.",
    },
  };
  const copy = supportCopy[locale];

  return (
    <div className="page narrow support-page">
      <section className="support-card support-main">
        <span className="support-kicker">Tako Lako</span>
        <h1>{copy.title}</h1>
        <p>{copy.intro}</p>
        <a
          className="primary full as-link"
          href={`https://t.me/${handle}`}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            event.preventDefault();
            openTelegramLink(`https://t.me/${handle}`);
          }}
        >
          {copy.telegram}: @{handle}
        </a>
      </section>
      <section className="support-card">
        <h2>{copy.stepsTitle}</h2>
        <ol>
          {copy.steps.map((step) => <li key={step}>{step}</li>)}
        </ol>
        <p className="support-note">{copy.note}</p>
      </section>
    </div>
  );
}

function Booking({
	locale,
	session,
	reservation,
	locations,
	locationCode,
	availability,
	guests,
	day,
	selected,
	loading,
	submitting,
	onLocation,
	onGuests,
	onDay,
	onSelect,
	onSubmit,
	onCancel,
}: {
	locale: Locale;
	session: Session | null;
	reservation: Reservation | null;
	locations: ReservationLocation[];
	locationCode: string;
	availability: ReservationAvailability | null;
	guests: number;
	day: string;
	selected: { date: string; minute: number } | null;
	loading: boolean;
	submitting: boolean;
	onLocation(code: string): void;
	onGuests(guests: number): void;
	onDay(day: string): void;
	onSelect(date: string, minute: number): void;
	onSubmit(): void;
	onCancel(): void;
}) {
	const copy = bookingCopy(locale);
	if (!session) {
		return (
			<div className="page narrow booking-page">
				<div className="page-title"><span>Tako Lako</span><h1>{copy.title}</h1></div>
				<OpenInTelegramCard locale={locale} />
			</div>
		);
	}
	if (loading && !reservation && !availability) {
		return <div className="state">{copy.loading}</div>;
	}
	if (reservation) {
		return (
			<div className="page narrow booking-page">
				<div className="page-title booking-title"><h1>{copy.booked}</h1></div>
				<section className="booking-active-card">
					<div className="booking-active-copy">
						<h2>{formatBookingDate(reservation.date, locale)}</h2>
						<div className="booking-active-details">
							<div><span>{copy.locationLabel}</span><strong>{reservationLocationName(reservation.location_code, locale, reservation.location_name)} · {reservation.location_address}</strong></div>
							<div><span>{copy.timeLabel}</span><strong>{formatBookingTime(reservation.start_minute)}–{formatBookingTime(reservation.end_minute)}</strong></div>
							<div><span>{copy.guestsLabel}</span><strong>{copy.guests(reservation.guests)}</strong></div>
						</div>
					</div>
					<button className="secondary full booking-cancel" type="button" disabled={submitting} onClick={onCancel}>
						{submitting ? copy.cancelling : copy.cancel}
					</button>
				</section>
			</div>
		);
	}
	const hasSlots = Boolean(availability?.days.some((day) => day.minutes.length));
	const location = locations.find((item) => item.code === locationCode);
	const availableDays = availability?.days.filter((item) => item.minutes.length) || [];
	const activeDay = availableDays.find((item) => item.date === day) || availableDays[0];
	return (
		<div className="page narrow booking-page">
			<div className="page-title booking-title"><h1>{copy.title}</h1><p>{copy.lead}</p></div>
			<section className="booking-locations" aria-label={copy.chooseLocation}>
				<strong>{copy.chooseLocation}</strong>
				<div className="booking-location-options" role="radiogroup" aria-label={copy.chooseLocation}>
					{locations.map((item) => (
						<button key={item.code} type="button" role="radio" aria-checked={locationCode === item.code}
							className={locationCode === item.code ? "booking-location active" : "booking-location"}
							disabled={!item.is_open || submitting} onClick={() => onLocation(item.code)}>
							<strong>{reservationLocationName(item.code, locale, item.name)}</strong>
							<span>{item.address}</span>
							{!item.is_open && <small>{copy.closed}</small>}
						</button>
					))}
				</div>
			</section>
			{location && !location.is_open && <div className="booking-empty">{copy.closed}</div>}
			{location?.is_open && <>
			<section className="booking-guests" aria-label={copy.guestLabel}>
				<span className="booking-guest-label">{copy.guestLabel}</span>
				{location.max_guests > 5 ? (
					<select className="booking-guest-select" aria-label={copy.guestLabel} value={guests} disabled={submitting} onChange={(event) => onGuests(Number(event.target.value))}>
						{Array.from({ length: location.max_guests }, (_, index) => index + 1).map((count) => <option key={count} value={count}>{copy.guests(count)}</option>)}
					</select>
				) : (
				<div className="booking-guest-options" role="radiogroup" aria-label={copy.guestLabel}>
					{Array.from({ length: location.max_guests }, (_, index) => index + 1).map((count) => (
						<button
							type="button"
							role="radio"
							aria-checked={guests === count}
							aria-label={copy.guests(count)}
							className={guests === count ? "active" : ""}
							disabled={submitting}
							key={count}
							onClick={() => onGuests(count)}
						>
							{count}
						</button>
					))}
				</div>
				)}
			</section>
			{activeDay && (
				<section className="booking-days">
					<div className="booking-date-list" aria-label={copy.chooseDate}>
						{availableDays.map((item) => (
							<button type="button" className={activeDay.date === item.date ? "active" : ""} aria-pressed={activeDay.date === item.date} key={item.date} onClick={() => onDay(item.date)}>{formatBookingDateCompact(item.date, locale)}</button>
						))}
					</div>
					<strong className="booking-time-label">{copy.chooseTime}</strong>
					<div className="booking-hours">
						{activeDay.minutes.map((minute) => {
							const active = selected?.date === activeDay.date && selected.minute === minute;
							return <button type="button" className={active ? "active" : ""} key={minute} disabled={submitting} onClick={() => onSelect(activeDay.date, minute)}>{formatBookingTime(minute)}</button>;
						})}
					</div>
				</section>
			)}
			{!loading && !hasSlots && <div className="booking-empty">{copy.empty}</div>}
			{selected && (
				<div className="booking-submit-bar">
					<div><span>{reservationLocationName(location.code, locale, location.name)} · {formatBookingDate(selected.date, locale)}</span><strong>{formatBookingTime(selected.minute)} · {copy.guests(guests)}</strong></div>
					<button className="primary" type="button" disabled={submitting} onClick={onSubmit}>{submitting ? copy.booking : copy.submit}</button>
				</div>
			)}
			</>}
		</div>
	);
}

function bookingCopy(locale: Locale) {
	if (locale === "sr") return {
		title: "Rezervacija stola", lead: "Izaberite lokaciju, broj gostiju i vreme.", loading: "Učitavanje...", booked: "Rezervacija je potvrđena",
		chooseLocation: "Izaberite lokaciju", locationLabel: "Lokacija", closed: "Rezervacije su trenutno zatvorene",
		guestLabel: "Broj gostiju", guestsLabel: "Gosti", timeLabel: "Vreme", chooseDate: "Izaberite datum", chooseTime: "Slobodno vreme", guests: (count: number) => `${count} ${count % 100 >= 11 && count % 100 <= 14 ? "gostiju" : count % 10 === 1 ? "gost" : count % 10 >= 2 && count % 10 <= 4 ? "gosta" : "gostiju"}`, noSlots: "Nema mesta", empty: "Trenutno nema slobodnih termina.",
		submit: "REZERVIŠI", booking: "REZERVIŠEMO...", cancel: "OTKAŽI REZERVACIJU", cancelling: "OTKAZUJEMO...",
		cancelTitle: "Otkazati rezervaciju?", cancelMessage: "Termin će odmah biti oslobođen.", cancelConfirm: "Otkaži",
	};
	if (locale === "en") return {
		title: "Table booking", lead: "Choose a location, the number of guests and a time.", loading: "Loading...", booked: "Booking confirmed",
		chooseLocation: "Choose a location", locationLabel: "Location", closed: "Bookings are currently closed",
		guestLabel: "Number of guests", guestsLabel: "Guests", timeLabel: "Time", chooseDate: "Choose a date", chooseTime: "Available times", guests: (count: number) => `${count} ${count === 1 ? "guest" : "guests"}`, noSlots: "Full", empty: "There are currently no available times.",
		submit: "BOOK TABLE", booking: "BOOKING...", cancel: "CANCEL BOOKING", cancelling: "CANCELLING...",
		cancelTitle: "Cancel the booking?", cancelMessage: "The time will become available immediately.", cancelConfirm: "Cancel",
	};
	return {
		title: "Бронь стола", lead: "Выберите адрес, количество гостей и время.", loading: "Загрузка...", booked: "Бронь подтверждена",
		chooseLocation: "Выберите адрес", locationLabel: "Точка", closed: "Бронирование временно закрыто",
		guestLabel: "Количество гостей", guestsLabel: "Гости", timeLabel: "Время", chooseDate: "Выберите дату", chooseTime: "Свободное время", guests: (count: number) => `${count} ${count % 100 >= 11 && count % 100 <= 14 ? "гостей" : count % 10 === 1 ? "гость" : count % 10 >= 2 && count % 10 <= 4 ? "гостя" : "гостей"}`, noSlots: "Мест нет", empty: "Сейчас свободного времени нет.",
		submit: "ЗАБРОНИРОВАТЬ", booking: "БРОНИРУЕМ...", cancel: "ОТМЕНИТЬ БРОНЬ", cancelling: "ОТМЕНЯЕМ...",
		cancelTitle: "Отменить бронь?", cancelMessage: "Время сразу станет доступно другим гостям.", cancelConfirm: "Отменить",
	};
}

function formatBookingTime(minutes: number): string {
	return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function formatBookingDate(date: string, locale: Locale): string {
	const value = new Date(`${date}T12:00:00`);
	const formatted = new Intl.DateTimeFormat(locale === "sr" ? "sr-Latn-RS" : locale === "en" ? "en-GB" : "ru-RU", {
		weekday: "long", day: "numeric", month: "long",
	}).format(value);
	return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function formatBookingDateCompact(date: string, locale: Locale): string {
	const value = new Date(`${date}T12:00:00`);
	const formatted = new Intl.DateTimeFormat(locale === "sr" ? "sr-Latn-RS" : locale === "en" ? "en-GB" : "ru-RU", {
		weekday: "short", day: "numeric", month: "short",
	}).format(value).replace(/\.$/, "");
	return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function Qty({ value, locale, onMinus, onPlus }: { value: number; locale: Locale; onMinus: () => void; onPlus: () => void }) {
  const copy = clientCopy(locale);
  return (
    <div className="qty">
      <button onClick={onMinus} aria-label={copy.minus}><Icon name="minus" size={16} /></button>
      <span>{value}</span>
      <button onClick={onPlus} aria-label={copy.plus}><Icon name="plus" size={16} /></button>
    </div>
  );
}

function Totals({ subtotal, total, locale }: { subtotal: number; total: number; locale: Locale }) {
  if (subtotal === total) {
    return (
      <div className="totals single-total">
        <div><span>{t(locale, "total")}</span><strong>{money(total)}</strong></div>
      </div>
    );
  }
  return (
    <div className="totals">
      <div><span>{t(locale, "subtotal")}</span><strong>{money(subtotal)}</strong></div>
      <div><span>{t(locale, "total")}</span><strong>{money(total)}</strong></div>
    </div>
  );
}

function checkoutPaymentMethods(methods: PaymentMethod[]): Array<Extract<PaymentMethod, "cash" | "crypto">> {
  const supported = methods.filter((method): method is Extract<PaymentMethod, "cash" | "crypto"> => method === "cash" || method === "crypto");
  return supported.length ? supported : ["cash"];
}

function paymentMethodTitle(method: Extract<PaymentMethod, "cash" | "crypto">, locale: Locale): string {
  if (method === "crypto") return "Crypto TEST";
  return checkoutCopy(locale).cashTitle;
}

function paymentMethodDescription(method: Extract<PaymentMethod, "cash" | "crypto">, fulfillmentType: FulfillmentType, locale: Locale): string {
  const copy = checkoutCopy(locale);
  if (method === "crypto") return copy.cryptoDescription;
  if (fulfillmentType === "pickup") return copy.cashPickupDescription;
  return copy.cashDeliveryDescription;
}

function paymentStatusLabel(order: Order, locale: Locale): string {
  const copy = clientCopy(locale);
  if (order.payment_method === "crypto") return order.payment_status === "PAID" ? "Crypto TEST · PAID" : "Crypto TEST";
  if (order.payment_method === "card") return order.payment_status === "PAID" ? `${copy.card} · ${copy.paid}` : copy.card;
  if (order.fulfillment_type === "pickup") return order.payment_status === "PAID" ? `${copy.cashPickup} · ${copy.paid}` : copy.cashPickup;
  return order.payment_status === "PAID" ? `${copy.cash} · ${copy.paid}` : copy.cash;
}

function fulfillmentText(order: OrderSummary, locale: Locale): string {
  const copy = clientCopy(locale);
  return order.fulfillment_type === "pickup" ? copy.pickup : copy.delivery;
}

function formatPickupTime(value?: string): string {
  if (!value) return "";
  return new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Belgrade" }).format(new Date(value));
}

function localizedStatus(order: OrderSummary, locale: Locale): string {
  const copy = clientCopy(locale);
  if (order.fulfillment_type === "pickup") {
    if (order.fulfillment_status === "NEW") return copy.pickupAccepted(formatPickupTime(order.pickup_at));
    if (order.fulfillment_status === "READY_FOR_PICKUP") return copy.pickupReady(formatPickupTime(order.pickup_at));
    if (order.fulfillment_status === "DELIVERED") return copy.pickupCompleted;
  }
  if (order.fulfillment_status === "OUT_FOR_DELIVERY") {
    if (order.courier_started_at) return t(locale, "delivery");
    return { ru: "Готов, ждёт курьера", sr: "Spremno, čeka dostavljača", en: "Ready, awaiting courier" }[locale];
  }
  if (locale === "ru") return orderStatusText(order);
  if (order.fulfillment_status === "NEW") return t(locale, "accepted");
  if (order.fulfillment_status === "DELIVERED") return t(locale, "delivered");
  return t(locale, "cancelled");
}

function fullOrderFromCache(orders: OrderSummary[], id: string): Order | undefined {
  const order = orders.find((entry) => entry.id === id);
  return order && isFullOrder(order) ? order : undefined;
}

function isFullOrder(order: OrderSummary): order is Order {
  return Array.isArray((order as Partial<Order>).items);
}

function isTerminalOrderStatus(status?: OrderSummary["fulfillment_status"]): boolean {
  return status === "DELIVERED" || status === "CANCELLED";
}

function orderPageMeta(page: OrderSummaryPage): Pick<OrderSummaryPage, "limit" | "offset" | "has_more"> {
  return {
    limit: page.limit || 20,
    offset: page.offset || 0,
    has_more: Boolean(page.has_more),
  };
}

function foodVisual(title: string): string {
  const lower = title.toLowerCase();
  if (lower.includes("хинкали")) return "🥟";
  if (lower.includes("хачапури")) return "🧀";
  if (lower.includes("чкмерули") || lower.includes("chkm") || lower.includes("ckm")) return "🍗";
  if (lower.includes("оджахури") || lower.includes("ojakhuri") || lower.includes("adzahuri")) return "🍲";
  if (lower.includes("чахохбили")) return "🍗";
  if (lower.includes("лобио")) return "🍲";
  if (lower.includes("салат") || lower.includes("salata")) return "🥗";
  if (lower.includes("баклажан") || lower.includes("patlid")) return "🍆";
  if (lower.includes("медовик") || lower.includes("картошка") || lower.includes("medovik") || lower.includes("kolac")) return "🍰";
  if (lower.includes("соус") || lower.includes("sos") || lower.includes("sacebeli")) return "🥣";
  if (lower.includes("лимонад") || lower.includes("натакхари") || lower.includes("natakhtari") || lower.includes("комбуч") || lower.includes("kombu") || lower.includes("coca-cola") || lower.includes("вода")) return "🥤";
  if (lower.includes("морс")) return "🍓";
  return "🍽️";
}

function menuPhotoURL(path: string, version?: number): string {
  const value = path.trim();
  if (!value) return "";
  if (/^(https?:|blob:|data:)/i.test(value)) return value;
  if (value.startsWith("/media/")) {
    const apiBase = String(import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
    const versioned = version && version > 0 ? `${value}${value.includes("?") ? "&" : "?"}v=${version}` : value;
    return apiBase ? `${apiBase}${versioned}` : versioned;
  }
  if (value.startsWith("/")) return value;
  return `/${value.replace(/^\/+/, "")}`;
}

function menuPhotoSrcSet(item: MenuItem): string | undefined {
  const variants = item.photo_variants;
  if (!variants) return undefined;
  const thumbnail = menuPhotoURL(variants.thumbnail?.url || "", item.version);
  const display = menuPhotoURL(variants.display?.url || "", item.version);
  const parts = [
    thumbnail ? `${thumbnail} ${variants.thumbnail.width || 360}w` : "",
    display ? `${display} ${variants.display.width || 1280}w` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : undefined;
}

function menuPhotoDimensions(item: MenuItem, hero: boolean): { width: number; height: number } | undefined {
  const variants = item.photo_variants;
  const preferred = hero ? variants?.display : variants?.thumbnail || variants?.display;
  if (!preferred || preferred.width <= 0 || preferred.height <= 0) return undefined;

  return { width: preferred.width, height: preferred.height };
}

function itemMinQuantity(item: MenuItem): number {
  return Math.max(1, item.min_quantity || 1);
}

function splitRecommendationDescription(description: string): { description: string; recommendationBadge?: string } {
  const text = (description || "").trim();
  if (!text) return { description: text };
  const prefixes = [
    { prefix: "Рекомендация от разработчика:", badge: "Рекомендация от разработчика" },
    { prefix: "Preporuka developera:", badge: "Preporuka developera" },
    { prefix: "Chef's recommendation:", badge: "Recommendation" },
  ];
  for (const { prefix, badge } of prefixes) {
    if (text.startsWith(prefix)) {
      return { description: text.slice(prefix.length).trim(), recommendationBadge: badge };
    }
  }
  return { description: text };
}

function recommendationBadgeForItem(item: MenuItem, locale: Locale): string | undefined {
  if (!recommendedMenuItemIDs.has(item.id)) return undefined;
  return locale === "ru" ? "Рекомендация от разработчика" : locale === "sr" ? "Preporuka developera" : "Recommendation";
}

function isDayOffRuntime(runtime?: AppData["runtime"]): boolean {
  return isLocationDayOff(runtime) || Boolean(runtime && !runtime.accepting_orders && runtime.reason === "manual_day_off");
}

function isLocationDayOff(runtime?: AppData["runtime"]): boolean {
  return Boolean(runtime && !runtime.accepting_orders && ["weekly_day_off", "location_day_off"].includes(runtime.reason));
}

function formatNextOpening(value: string | undefined, locale: Locale, timezone = "Europe/Belgrade"): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = displayDateParts(date, timezone);
  const weekday = fullWeekdayText(parts.dayOfWeek, locale);
  const month = fullMonthText(parts.month - 1, locale);
  const day = parts.day;
  const time = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  if (locale === "en") return `${weekday} ${day} ${month} at ${time}`;
  if (locale === "sr") return `${weekday} ${day} ${month} u ${time}`;
  return `${weekday} ${day} ${month} в ${time}`;
}

function displayDateParts(value: Date, timezone: string): { month: number; day: number; dayOfWeek: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(value);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value || 0);
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  return {
    month,
    day,
    dayOfWeek: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    hour: pick("hour"),
    minute: pick("minute"),
  };
}

function fullWeekdayText(day: number, locale: Locale): string {
  const ru = ["в воскресенье", "в понедельник", "во вторник", "в среду", "в четверг", "в пятницу", "в субботу"];
  const sr = ["u nedelju", "u ponedeljak", "u utorak", "u sredu", "u četvrtak", "u petak", "u subotu"];
  const en = ["on Sunday", "on Monday", "on Tuesday", "on Wednesday", "on Thursday", "on Friday", "on Saturday"];
  if (locale === "en") return en[day] || en[0];
  if (locale === "sr") return sr[day] || sr[0];
  return ru[day] || ru[0];
}

function fullMonthText(month: number, locale: Locale): string {
  const ru = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const sr = ["januara", "februara", "marta", "aprila", "maja", "juna", "jula", "avgusta", "septembra", "oktobra", "novembra", "decembra"];
  const en = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  if (locale === "en") return en[month] || en[0];
  if (locale === "sr") return sr[month] || sr[0];
  return ru[month] || ru[0];
}

function dayOffTitle(runtime: AppData["runtime"] | undefined, locale: Locale): string {
  const title = (runtime?.day_off_banner || "").trim();
  if (locale !== "ru" || !title || /^\?+$/.test(title)) return t(locale, "closed");
  return title;
}

function locationDayOffTitle(location: RestaurantLocation, locale: Locale): string {
  const name = reservationLocationName(location.code, locale, location.name);
  if (locale === "ru") return `Сегодня в ${location.code === "podbara" ? "Подбаре" : "Телепе"} выходной`;
  if (locale === "sr") return `${name} danas ne radi`;
  return `${name} is closed today`;
}

function profileLabel(profile: Pick<Session, "telegram_user_id" | "username" | "first_name">): string {
  const username = (profile.username || "").trim();
  if (username) return username.startsWith("@") ? username : `@${username}`;
  const firstName = (profile.first_name || "").trim();
  if (firstName) return firstName;
  return `TG ${profile.telegram_user_id}`;
}

function profileInitials(profile: Pick<Session, "username" | "first_name">): string {
  const source = (profile.first_name || profile.username || "TG").trim();
  return source.slice(0, 2).toUpperCase();
}

function activeOrderExistsText(locale: Locale): string {
  if (locale === "sr") return "Već imate aktivnu porudžbinu. Novu možete poslati kada preuzmete ili primite trenutnu.";
  if (locale === "en") return "You already have an active order. You can place another after the current one is collected or delivered.";
  return "У вас уже есть активный заказ. Новый можно оформить после получения текущего.";
}

function activeOrderLockCopy(locale: Locale, order: OrderSummary): { eyebrow: string; title: string; description: string; button: string } {
  const number = `#${order.public_number}`;
  if (locale === "sr") return {
    eyebrow: "Aktivna porudžbina",
    title: `Porudžbina ${number} je u toku`,
    description: "Nova porudžbina biće dostupna kada preuzmete ili primite ovu.",
    button: `Otvori porudžbinu ${number}`,
  };
  if (locale === "en") return {
    eyebrow: "Active order",
    title: `Order ${number} is in progress`,
    description: "You can place another order after this one is collected or delivered.",
    button: `Open order ${number}`,
  };
  return {
    eyebrow: "Активный заказ",
    title: `Заказ ${number} уже выполняется`,
    description: "Новый заказ можно оформить после получения текущего.",
    button: `Открыть заказ ${number}`,
  };
}

function sameRuntime(current: Runtime | null, incoming: Runtime): boolean {
  if (!current) return false;
  return current.accepting_orders === incoming.accepting_orders
    && current.reason === incoming.reason
    && current.next_opening === incoming.next_opening
    && current.day_off_banner === incoming.day_off_banner
    && current.flat_delivery_fee_minor === incoming.flat_delivery_fee_minor
    && current.delivery_minimum_order_minor === incoming.delivery_minimum_order_minor
    && current.delivery_enabled === incoming.delivery_enabled
    && current.currency === incoming.currency
    && current.enabled_payments.join(",") === incoming.enabled_payments.join(",")
    && current.supported_locales.join(",") === incoming.supported_locales.join(",")
    && current.support_text === incoming.support_text
    && current.terms_url === incoming.terms_url
    && current.cash_location_required === incoming.cash_location_required
    && current.cash_location_radius_meters === incoming.cash_location_radius_meters
    && current.pickup_enabled === incoming.pickup_enabled
    && current.pickup_address === incoming.pickup_address
    && current.pickup_map_url === incoming.pickup_map_url
    && current.pickup_min_lead_minutes === incoming.pickup_min_lead_minutes
    && current.pickup_slot_minutes === incoming.pickup_slot_minutes
    && current.pickup_last_time === incoming.pickup_last_time
    && current.delivery_timing_enabled === incoming.delivery_timing_enabled
    && current.delivery_min_lead_minutes === incoming.delivery_min_lead_minutes
    && current.delivery_slot_minutes === incoming.delivery_slot_minutes
    && current.delivery_last_target_time === incoming.delivery_last_target_time;
}

function errorText(err: unknown, locale: Locale = "ru"): string {
  const code = typeof err === "object" && err && "code" in err ? String((err as { code: unknown }).code) : String((err as Error)?.message || err);
  const details = typeof err === "object" && err && "details" in err ? (err as { details?: Record<string, unknown> }).details : undefined;
  if (code === "DELIVERY_MINIMUM_NOT_MET") {
    return deliveryMinimumText(locale, Number(details?.minimum_order_minor || 2000), Number(details?.subtotal_minor || 0));
  }
  if (code === "DELIVERY_SLOT_UNAVAILABLE" && typeof details?.next_available_at === "string") {
    const next = formatPickupTime(details.next_available_at);
    const delay = Number(details.queue_delay_minutes || 0);
    if (locale === "en") return `That time just filled up. Nearest available: ${next}${delay ? `, about ${delay} min later` : ""}.`;
    if (locale === "sr") return `Taj termin je upravo popunjen. Najbliži slobodan: ${next}${delay ? `, oko ${delay} min kasnije` : ""}.`;
    return `На это время уже набралась очередь. Ближайшее свободное — ${next}${delay ? `, ожидание около ${delay} мин` : ""}.`;
  }
  const messages = {
    ru: {
      MANUAL_DAY_OFF: "Сегодня выходной",
      RESTAURANT_CLOSED: "Сейчас заказы не принимаются",
      ITEM_UNAVAILABLE: "Одно из блюд недоступно",
      INVALID_QUANTITY: "Проверьте количество блюд",
      EMPTY_CART: "В корзине нет доступных блюд",
      IDEMPOTENCY_CONFLICT: "Заказ уже отправляется. Проверьте статус",
      ACTIVE_ORDER_EXISTS: activeOrderExistsText("ru"),
      ORDER_STATUS_CONFLICT: "Заказ уже изменился. Обновите экран и проверьте статус.",
      CALCULATION_EXPIRED: "Цены или заказ изменились. Пересчитайте сумму.",
      AUTH_INVALID: "Telegram авторизация не прошла",
      CONTACT_NOT_VERIFIED: "Контакт Telegram не подтверждён",
      CASH_LOCATION_REQUIRED: "Для оплаты наличными подтвердите местоположение",
      CASH_LOCATION_OUTSIDE: "Вы слишком далеко от Нови Сада для оплаты наличными",
      CASH_LOCATION_INACCURATE: "Геолокация неточная. Повторите проверку у окна или на улице.",
      PICKUP_UNAVAILABLE: "Самовывоз сейчас недоступен",
      PICKUP_SLOT_UNAVAILABLE: "Это время уже недоступно. Выберите другой слот.",
		DELIVERY_UNAVAILABLE: "Доставка временно недоступна. Можно оформить самовывоз.",
		DELIVERY_TIMING_UNAVAILABLE: "На сегодня свободного времени уже нет.",
		DELIVERY_SLOT_UNAVAILABLE: "На это время уже набралась очередь. Выберите ближайший свободный вариант.",
		DELIVERY_TIME_INVALID: "Выберите доступное время из списка.",
			RESERVATION_UNAVAILABLE: "Это время только что заняли. Выберите другое.",
			RESERVATION_LOCATION_CLOSED: "Бронирование в этой точке сейчас закрыто. Выберите другую точку.",
			ACTIVE_RESERVATION_EXISTS: "У вас уже есть активная бронь.",
      INVALID_INPUT: "Проверьте адрес и данные заказа",
      RATE_LIMITED: "Слишком много запросов. Подождите минуту и попробуйте ещё раз.",
      INTERNAL: "Сервер недоступен. Попробуйте ещё раз",
      SERVER_UNAVAILABLE: "Сервер недоступен. Попробуйте ещё раз",
    },
    sr: {
      MANUAL_DAY_OFF: "Danas je neradni dan",
      RESTAURANT_CLOSED: "Porudžbine trenutno nisu dostupne",
      ITEM_UNAVAILABLE: "Jedno od jela nije dostupno",
      INVALID_QUANTITY: "Proverite količinu jela",
      EMPTY_CART: "U korpi nema dostupnih jela",
      IDEMPOTENCY_CONFLICT: "Porudžbina se već šalje. Proverite status.",
      ACTIVE_ORDER_EXISTS: activeOrderExistsText("sr"),
      ORDER_STATUS_CONFLICT: "Porudžbina se promenila. Osvežite ekran i proverite status.",
      CALCULATION_EXPIRED: "Cene ili porudžbina su se promenile. Ponovo izračunajte iznos.",
      AUTH_INVALID: "Telegram autorizacija nije prošla",
      CONTACT_NOT_VERIFIED: "Telegram kontakt nije potvrđen",
      CASH_LOCATION_REQUIRED: "Za plaćanje gotovinom potvrdite lokaciju",
      CASH_LOCATION_OUTSIDE: "Predaleko ste od Novog Sada za plaćanje gotovinom",
      CASH_LOCATION_INACCURATE: "Geolokacija nije dovoljno precizna. Ponovite proveru pored prozora ili napolju.",
      PICKUP_UNAVAILABLE: "Lično preuzimanje trenutno nije dostupno",
      PICKUP_SLOT_UNAVAILABLE: "Ovaj termin više nije dostupan. Izaberite drugi.",
		DELIVERY_UNAVAILABLE: "Dostava je trenutno nedostupna. Možete izabrati lično preuzimanje.",
		DELIVERY_TIMING_UNAVAILABLE: "Danas više nema slobodnih termina.",
		DELIVERY_SLOT_UNAVAILABLE: "Ovaj termin je popunjen. Izaberite sledeći slobodan.",
		DELIVERY_TIME_INVALID: "Izaberite dostupno vreme sa liste.",
			RESERVATION_UNAVAILABLE: "Ovaj termin je upravo rezervisan. Izaberite drugi.",
			RESERVATION_LOCATION_CLOSED: "Rezervacije na ovoj lokaciji su trenutno zatvorene. Izaberite drugu lokaciju.",
			ACTIVE_RESERVATION_EXISTS: "Već imate aktivnu rezervaciju.",
      INVALID_INPUT: "Proverite adresu i podatke porudžbine",
      RATE_LIMITED: "Previše zahteva. Sačekajte minut i pokušajte ponovo.",
      INTERNAL: "Server nije dostupan. Pokušajte ponovo.",
      SERVER_UNAVAILABLE: "Server nije dostupan. Pokušajte ponovo.",
    },
    en: {
      MANUAL_DAY_OFF: "We are closed today",
      RESTAURANT_CLOSED: "Orders are not accepted now",
      ITEM_UNAVAILABLE: "One of the items is unavailable",
      INVALID_QUANTITY: "Check item quantities",
      EMPTY_CART: "There are no available items in the cart",
      IDEMPOTENCY_CONFLICT: "The order is already being submitted. Check the status.",
      ACTIVE_ORDER_EXISTS: activeOrderExistsText("en"),
      ORDER_STATUS_CONFLICT: "The order has changed. Refresh the screen and check the status.",
      CALCULATION_EXPIRED: "Prices or the order changed. Recalculate the total.",
      AUTH_INVALID: "Telegram authorization failed",
      CONTACT_NOT_VERIFIED: "Telegram contact is not confirmed",
      CASH_LOCATION_REQUIRED: "Confirm your location for cash payment",
      CASH_LOCATION_OUTSIDE: "You are too far from Novi Sad for cash payment",
      CASH_LOCATION_INACCURATE: "Geolocation is not accurate enough. Repeat the check near a window or outside.",
      PICKUP_UNAVAILABLE: "Pickup is currently unavailable",
      PICKUP_SLOT_UNAVAILABLE: "This pickup time is no longer available. Choose another slot.",
		DELIVERY_UNAVAILABLE: "Delivery is temporarily unavailable. You can choose pickup.",
		DELIVERY_TIMING_UNAVAILABLE: "There are no delivery preparation slots left today.",
		DELIVERY_SLOT_UNAVAILABLE: "That time just filled up. Choose the nearest available slot.",
		DELIVERY_TIME_INVALID: "Choose an available time from the list.",
			RESERVATION_UNAVAILABLE: "This time was just booked. Choose another one.",
			RESERVATION_LOCATION_CLOSED: "Bookings at this location are currently closed. Choose another location.",
			ACTIVE_RESERVATION_EXISTS: "You already have an active reservation.",
      INVALID_INPUT: "Check the address and order details",
      RATE_LIMITED: "Too many requests. Wait a minute and try again.",
      INTERNAL: "Server is unavailable. Try again.",
      SERVER_UNAVAILABLE: "Server is unavailable. Try again.",
    },
  } satisfies Record<Locale, Record<string, string>>;
  const localeMessages: Record<string, string> = messages[locale];
  return localeMessages[code] || localeMessages.SERVER_UNAVAILABLE;
}

function deliveryMinimumText(locale: Locale, minimum: number, subtotal: number): string {
  const remaining = Math.max(0, minimum - subtotal);
  if (locale === "en") return `Delivery minimum is ${money(minimum)}. Add ${money(remaining)} more.`;
  if (locale === "sr") return `Minimalna dostava je ${money(minimum)}. Dodajte još ${money(remaining)}.`;
  return `Минимум для доставки — ${money(minimum)}. Добавьте ещё на ${money(remaining)}.`;
}
