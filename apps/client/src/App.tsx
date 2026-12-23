import type { FulfillmentType, MenuItem, Order, OrderSummary, OrderSummaryPage, PaymentMethod, Reservation, ReservationAvailability, ReservationLocation, RestaurantLocation, Role, Runtime } from "@tk-delivery/api-client/generated";
import { createSingleFlightAuthRetry, isAuthErrorLike } from "@tk-delivery/api-client/auth-retry";
import { installPerformanceBeacon } from "@tk-delivery/api-client/performance";
import { startVisiblePolling } from "@tk-delivery/api-client/polling";
import { isComboCategory, reservationLocationName } from "@tk-delivery/api-client/reservation-locations";
import { isOwnerTelegramId, roleLinks } from "@tk-delivery/api-client/role-switch";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createApi } from "./api";
import { cityLocationCopy, cityLocationFailure, cityLocationHelpCopy, requestCityLocation, type CityLocationFailure } from "./city-location";
import { CityLocationHelp } from "./CityLocationHelp";
import { clientCopy, localizedWeightText } from "./client-copy";
import { orderStatusText } from "./fixtures";
import { t } from "./i18n";
import { Icon } from "./Icon";
import { CategoryBar, Sheet, useMenuPosition } from "./MenuNavigation";
import { ServiceChoice, ServiceTabs, Language, deliveryTerms, services } from "./ServiceChoice";
import type { ActiveLocationCode } from "@tk-delivery/api-client/generated";
import { currentRestaurant } from "@tk-delivery/api-client/reservation-locations";
import { termsVersion } from "./legal-version";
import { money } from "./money";
import { currentRoute, navigate, replaceRoute, routeFromStartParam, routeService, routeToHash } from "./route";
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
  repeatCart,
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
import { bookingDate, bookingDays } from "./booking";
import type { DeliverySlots } from "@tk-delivery/api-client/generated";

const clientBotMiniAppURL = "https://t.me/TakoLako_main_bot?startapp";
const devSandbox = import.meta.env.VITE_DEV_SANDBOX === "true";
const developerTelegramURL = "https://t.me/eqwertyry";

const borjomiMenuItemID = "e487229d-84ed-4bdf-94ad-e6e51f6ec382";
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

const deliveryKitchen = {code: "delivery", name: "Delivery", address: ""} as const;

export function App() {
  const [entryRoute, setEntryRoute] = useState<Route>(initialClientRoute);
  const [service, setService] = useState<ActiveLocationCode | null>(() => {
    const target = routeService(entryRoute, window.location.hash);
    if (target !== undefined) return target;
    try { if (sessionStorage.getItem("tk-service") === "delivery") return "delivery"; } catch {}
    return "podbara";
  });
  const [publicLocale, setPublicLocale] = useState(() => loadLocale(initialLocale()));
  const portal = isPortalPath() && !rawInitData();

  useEffect(() => {
    if (service) {
      try { sessionStorage.setItem("tk-service", service); } catch {}
    } else setPublicLocale(loadLocale(initialLocale()));
  }, [service]);

  useEffect(() => {
    const onHash = () => {
      const route = currentRoute();
      const target = routeService(route, window.location.hash);
      if (target !== undefined) setService(target);
      else if (history.state?.service) setService(history.state.service);
      history.replaceState({ ...history.state, inApp: true, service: target || history.state?.service || service }, "");
      setEntryRoute(route);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [service]);

  if (portal && !isPublicInformationRoute(entryRoute)) {
    return <PortalLanding locale={loadLocale(initialLocale())} />;
  }
  if (isPublicInformationRoute(entryRoute) && !rawInitData()) {
    return <Shell locale={publicLocale} route={entryRoute} onLocale={(locale) => { saveLocale(locale); setPublicLocale(locale); }} cartQuantity={0}>
      <PublicInformation route={entryRoute} locale={publicLocale} support="@Tako_Lako_N" />
    </Shell>;
  }
  if (!service && entryRoute.name === "menu") {
    return <ServiceChoice locale={publicLocale} onLocale={next => {saveLocale(next); setPublicLocale(next)}} />;
  }
  const code = service || "podbara";
  return <ClientMiniApp key={code} route={entryRoute} location={code === "delivery" ? deliveryKitchen : currentRestaurant}
    onSwitch={setService} onChoose={() => {
      history.replaceState(null, "", "#/");
      setEntryRoute({name:"menu"});
      setService(null);
    }} />;
}

function ClientMiniApp({location, route, onChoose, onSwitch}: {
  route: Route;
  location: typeof currentRestaurant | typeof deliveryKitchen;
  onChoose: () => void;
  onSwitch: (code: ActiveLocationCode) => void;
}) {
  const delivery = location.code === "delivery";
  const fulfillmentType: FulfillmentType = delivery ? "delivery" : "pickup";
  const api = useMemo(() => createApi(location.code), [location.code]);
  const [locale, setLocale] = useState<Locale>(() => loadLocale(initialLocale()));
  const [dayOffMenuVisible, setDayOffMenuVisible] = useState(false);
  const [cart, setCart] = useState<CartState>(() => loadCart(location.code));
  const [additionCart, setAdditionCart] = useState<CartState>({ version: 1, lines: {} });
  const [draft, setDraft] = useState<CheckoutDraft>(() => {
    const stored = loadCheckoutDraft(location.code);
    return {...stored, pickupLocationCode: delivery ? "" : location.code, fulfillmentType};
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
  const [pickupSlots, setPickupSlots] = useState<PickupSlots | null>(null);
  const [deliverySlots, setDeliverySlots] = useState<DeliverySlots | null>(null);
  const [slotError, setSlotError] = useState("");
  const [slotRetry, setSlotRetry] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState<CheckoutMethod>("cash");
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationFallback, setLocationFallback] = useState<CityLocationFailure | null>(null);
  const [locationBotRequested, setLocationBotRequested] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [restoredCheckoutSignature, setRestoredCheckoutSignature] = useState("");
  const [loading, setLoading] = useState(!data.runtime);
  const [reconnect, setReconnect] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const calcRequest = useRef(0);
  const [cartNote, setCartNote] = useState("");
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const needsTimeChoice = useRef(false);
  const [additionSubmitting, setAdditionSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
	const [reservation, setReservation] = useState<Reservation | null>(null);
	const [reservationLocations, setReservationLocations] = useState<ReservationLocation[]>([]);
	const reservationLocation = currentRestaurant.code;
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
  const threshold=data.runtime?.delivery_free_from_minor ?? 0;
  const quotedFee = delivery && subtotal && (!threshold || subtotal < threshold) ? data.runtime?.flat_delivery_fee_minor ?? 0 : 0;
  const total = subtotal + quotedFee;
  const checkoutOpen = Boolean(data.runtime?.accepting_orders && (delivery ? data.runtime.delivery_enabled : data.runtime.pickup_enabled));
  const previewOnly = delivery && !checkoutOpen;
  const activeOrder = data.orders.find((order) => !isTerminalOrderStatus(order.fulfillment_status));
  const allowConcurrentDevOrders = devSandbox && data.session?.telegram_user_id === 1048084234;
  const locationDayOff = isLocationDayOff(data.runtime);
  const dayOffBlocked = !delivery && isDayOffRuntime(data.runtime) && !dayOffMenuVisible && (locationDayOff
    ? ["menu", "cart", "checkout"].includes(route.name)
    : !isOwnerTelegramId(data.session?.telegram_user_id));
  const paymentMethods = useMemo(() => checkoutPaymentMethods(data.runtime?.enabled_payments || []), [data.runtime?.enabled_payments]);
  const cashLocationRequired = data.runtime?.cash_location_required ?? true;
  const deliveryEnabled = data.runtime?.delivery_enabled === true;
  const persistentCityEnabled = verifiedContact?.city_verification_enabled === true;
  const savedCityVerified = persistentCityEnabled && Boolean(verifiedContact?.city_verified_at);
  const deliveryTimingEnabled = delivery && data.runtime?.delivery_timing_enabled === true;
  const canScheduleDelivery = deliveryTimingEnabled && data.session?.delivery_timing_access === true;
  const scheduledDelivery = canScheduleDelivery && draft.deliveryTimeMode === "SCHEDULED";
  const deliveryTimeReady = !deliveryTimingEnabled || (scheduledDelivery
    ? deliverySlots?.slots.some(slot => slot.available && slot.target_at === draft.deliveryRequestedAt) === true
    : Boolean(deliverySlots?.asap));

  const routedOrder = route.name === "order"
    ? data.orders.find((order) => order.id === route.id)
    : route.name === "add"
      ? data.orders.find((order) => order.id === route.id)
    : undefined;
  const routedOrderId = route.name === "order" || route.name === "add" ? route.id : "";
  useEffect(() => {
    const code = routedOrder?.menu_location_code;
    if (code && code !== "telep" && code !== location.code) onSwitch(code);
  }, [routedOrder?.menu_location_code, location.code]);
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

  const bootstrap = useCallback(async (signal?: AbortSignal) => {
    setError("");
    const response = await api.bootstrap(locale);
    if (signal?.aborted) return null;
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
    const controller = new AbortController();
    setLoading(true);
    bootstrap(controller.signal)
      .catch((err) => alive && setError(errorText(err, locale)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
      controller.abort();
    };
  }, [bootstrap, publicInformationRoute, reconnect]);

  useEffect(() => {
    const restore = () => setReconnect(value => value + 1);
    window.addEventListener("online", restore);
    return () => window.removeEventListener("online", restore);
  }, []);

  useEffect(() => {
    if (publicInformationRoute) return;
    return startVisiblePolling(async (signal) => {
      const runtime = await api.runtime(signal);
      if (!signal.aborted) setData((current) => sameRuntime(current.runtime, runtime) ? current : { ...current, runtime });
    }, 10000);
  }, [publicInformationRoute]);

  const menuVisible = route.name === "menu" || route.name === "dish";
  const inCart = route.name === "cart" || route.name === "checkout";
  useMenuPosition(menuVisible);
  useEffect(() => syncBackButton(route, () => {
    const sheet = document.querySelector<HTMLDialogElement>("dialog[open]");
    if (sheet) { sheet.close(); return; }
    if (confirmDialog) { closeConfirm(false); return; }
    if (document.querySelector(".client-popover-layer")) return;
    if (route.name === "menu" || route.name === "booking") return onChoose();
    backToApp();
  }), [route, confirmDialog,onChoose]);

  useEffect(() => {
    if (!menuVisible) window.scrollTo({ top: 0, behavior: "auto" });
  }, [route, menuVisible]);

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
    if (paymentMethods.includes(paymentMethod)) return;
    if (paymentMethod === "terminal") {
      setTermsAccepted(false);
      setError(errorText({code:"TERMINAL_UNAVAILABLE"}, locale));
    }
    setPaymentMethod(paymentMethods[0] || "cash");
  }, [paymentMethod, paymentMethods, locale]);

  useEffect(() => {
    setSlotError("");
    if (!token || !inCart || fulfillmentType !== "pickup" || !checkoutOpen || !data.runtime?.pickup_enabled || !cartQuantity) {
      setPickupSlots(null);
      return;
    }
    return startVisiblePolling(async (signal) => {
      try {
        const response = await withAuth(authToken => api.pickupSlots(authToken), token);
        if (signal.aborted) return;
        setPickupSlots(response);
        setSlotError("");
        const selected = latestDraft.current.pickupAt;
        if (selected && !response.slots.some(slot => slot.pickup_at === selected)) {
          needsTimeChoice.current = true;
          updateDraft({ pickupAt: "" });
          setTermsAccepted(false);
        } else if (!selected && !needsTimeChoice.current && response.slots.length) {
          updateDraft({ pickupAt: response.slots[0].pickup_at });
        }
      } catch (err) {
        if (signal.aborted) return;
        setPickupSlots(null);
        setSlotError(errorText(err, locale));
      }
    }, 30000, true);
  }, [token, inCart, fulfillmentType, locale, withAuth, checkoutOpen, data.runtime?.pickup_enabled, !!cartQuantity, slotRetry, reconnect]);

  useEffect(() => {
    if (!token || !inCart || fulfillmentType !== "delivery" || !deliveryEnabled || !deliveryTimingEnabled || !checkoutOpen || !cartQuantity) {
      setDeliverySlots(null);
      if (fulfillmentType === "delivery") setSlotError("");
      return;
    }
    return startVisiblePolling(async (signal) => {
      try {
        const slots = await withAuth(authToken => api.deliverySlots(authToken), token);
        if (signal.aborted) return;
        setDeliverySlots(slots);
        setSlotError("");
      } catch (err) {
        if (signal.aborted) return;
        setDeliverySlots(null);
        setSlotError(errorText(err, locale));
      }
    }, 30_000, true);
  }, [token, route.name, fulfillmentType, locale, withAuth, deliveryEnabled, deliveryTimingEnabled, slotRetry, reconnect, !!cartQuantity, checkoutOpen]);

  useEffect(() => {
    if (!token || !checkoutSignature || restoredCheckoutSignature === checkoutSignature) return;
    const progress = loadCheckoutProgress(checkoutSignature, location.code);
    setRestoredCheckoutSignature(checkoutSignature);
    if (!progress) return;
    setCalculation(progress.calculation);
    if (!progress.cashLocation) return;
    setCashLocation(progress.cashLocation);
    let current = true;
    const challengeId = progress.cashLocation.id;
    withAuth((authToken) => api.getCashLocationChallenge(authToken, challengeId), token)
      .then((next) => {
        if (!current) return;
        if (next.status === "EXPIRED" || next.status === "USED") {
          setCashLocation(null);
          saveCheckoutProgress(checkoutSignature, progress.calculation, null, location.code);
          return;
        }
        setCashLocation(next);
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, [token, checkoutSignature, withAuth]);

  useEffect(() => {
    if (!checkoutSignature || restoredCheckoutSignature !== checkoutSignature) return;
    saveCheckoutProgress(checkoutSignature, calculation, cashLocation, location.code);
  }, [checkoutSignature, restoredCheckoutSignature, calculation, cashLocation]);

  useEffect(() => {
    if (
      !token || !inCart || paymentMethod === "crypto" || !cashLocationRequired ||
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
    if (!token || !inCart || verifiedContact?.verified) return;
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
					setSelectedReservation(null);
					setReservationIdempotencyKey("");
					setError("");
					return;
				}
				if (availabilityResult.error) throw availabilityResult.error;
				const availability = availabilityResult.value;
				setReservationAvailability(availability);
				if (availability) {
					setReservationDay(current => bookingDate(current, availability.days));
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
    if (next === locale) return;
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

  async function refreshMenu(){
    const menu=await api.menu(locale);
    const categories=normalizeMenuCategories(menu.categories);
    saveCachedPublicData(locale,menu.menu_revision ?? 0,categories,location.code);
    setData(current=>({...current,categories}));
    return categories;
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
    clearCheckoutProgress(location.code);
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
    clearCheckoutProgress(location.code);
    haptic();
  }

  useEffect(() => {
    if (!data.runtime) return;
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
        if(quantity!==line.quantity || line.unitPriceMinor!==item.price_minor) setCartNote(pricesChanged(locale));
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
      clearCheckoutProgress(location.code);
    }
    if (!changed) return;
    setTermsAccepted(false);
    const next = { version: 1, lines: nextLines } satisfies CartState;
    setCart(next);
    saveCart(next, location.code);
    setCalculation(null);
    setCashLocation(null);
    clearCheckoutProgress(location.code);
  }, [cart.lines, itemLookup, !!data.runtime]);

  function updateDraft(patch: Partial<CheckoutDraft>) {
    const next = { ...latestDraft.current, ...patch };
    latestDraft.current = next;
    if (patch.pickupAt) needsTimeChoice.current = false;
    setDraft(next);
    saveCheckoutDraft(next,location.code);
    if (next.deliveryTimeMode !== draft.deliveryTimeMode || next.deliveryRequestedAt !== draft.deliveryRequestedAt) {
      calcRequest.current++;
      resetPendingIdempotencyKey(location.code);
      setCalculation(null);
      setCashLocation(null);
      clearCheckoutProgress(location.code);
    }
  }

  const activeCalc = useRef("");
  activeCalc.current = checkoutSignature + ":" + quotedFee + ":" + deliveryTimingEnabled + ":" + scheduledDelivery;
  useEffect(() => {
    const target = calculation?.delivery_target_at;
    const wrongTiming = fulfillmentType === "delivery" && data.runtime && (Boolean(target) !== deliveryTimingEnabled ||
      (scheduledDelivery && Date.parse(target || "") !== Date.parse(draft.deliveryRequestedAt)));
    if (calculation && (!checkoutOpen || calculation.delivery_fee_minor !== quotedFee || wrongTiming)) {
      setCalculation(null);
      setCashLocation(null);
      setTermsAccepted(false);
      clearCheckoutProgress(location.code);
    }
  }, [checkoutOpen, quotedFee, calculation, fulfillmentType, data.runtime, deliveryTimingEnabled, scheduledDelivery, draft.deliveryRequestedAt]);
  async function calculate() {
    const signature=activeCalc.current;
    const request=++calcRequest.current;
    if (!token || availableCartLines.length === 0 || (fulfillmentType === "delivery" && !deliveryTimeReady)) return null;
    const result = await withAuth(
      (authToken) => api.calculate(
        authToken,
        availableCartLines.map((line) => ({ item_id: line.itemId, quantity: line.quantity })),
        fulfillmentType,
        fulfillmentType === "delivery" && deliveryTimingEnabled ? {
          delivery_time_mode: scheduledDelivery ? "SCHEDULED" : "ASAP",
          delivery_requested_at: scheduledDelivery ? draft.deliveryRequestedAt : undefined,
        } : undefined,
      ),
      token,
    ).catch(async (err) => {
      if (request !== calcRequest.current || signature !== activeCalc.current) return null;
      if (err?.code === "DELIVERY_SLOT_UNAVAILABLE" || err?.code === "DELIVERY_TIMING_UNAVAILABLE") {
        if (scheduledDelivery) updateDraft({ deliveryRequestedAt: "" });
        setSlotRetry(attempt => attempt + 1);
      }
      if (["ITEM_UNAVAILABLE","INVALID_QUANTITY","MENU_CHANGED"].includes(err?.code)) {
        setTermsAccepted(false);
        await refreshMenu().catch(() => undefined);
      }
      throw err;
    });
    if(!result || request!==calcRequest.current || signature!==activeCalc.current) return null;
    if(result.delivery_fee_minor !== quotedFee) {
      const runtime = await api.runtime();
      if(request !== calcRequest.current || signature !== activeCalc.current) return null;
      setData(previous => ({...previous, runtime}));
      setTermsAccepted(false);
      setCartNote(pricesChanged(locale));
      return null;
    }
    if(result.items.some(item=>item.unit_price_minor!==cart.lines[item.item_id]?.unitPriceMinor)){
      await refreshMenu();
      setCartNote(pricesChanged(locale));
      throw new Error("PRICE_CHANGED");
    }
    setCalculation(result);
    setCashLocation(null);
    return result;
  }

  const adding = useRef(false);
  const additionRequest = useRef(0);
  const additionKey = useRef("");
  additionKey.current = route.name === "add" ? route.id + additionSignature : "";
  async function calculateAddition(orderId: string) {
    const request = ++additionRequest.current;
    const key = additionKey.current;
    if (!token || availableAdditionLines.length === 0) return null;
    const result = await withAuth(
      (authToken) => api.calculateAddition(
        authToken,
        orderId,
        availableAdditionLines.map((line) => ({ item_id: line.itemId, quantity: line.quantity })),
      ),
      token,
    );
    if (request !== additionRequest.current || key !== additionKey.current) return null;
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
      saveCheckoutProgress(checkoutSignature, calc, challenge, location.code);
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

  const repeatBusy=useRef(false);
  async function repeatOrder(order:Order) {
    if(order.menu_location_code!==location.code || !isTerminalOrderStatus(order.fulfillment_status) || repeatBusy.current) return;
    repeatBusy.current=true;
    try {
      if(cartLines.length && !await askConfirm({
        title: locale==="ru"?"Заменить корзину?":locale==="sr"?"Zameniti korpu?":"Replace cart?",
        message:locale==="ru"?"Блюда в корзине будут заменены.":locale==="sr"?"Postojeća jela će biti zamenjena.":"Existing items will be replaced.",
        confirmLabel:locale==="ru"?"Заменить":locale==="sr"?"Zameni":"Replace",cancelLabel:ui.back
      })) return;
      const categories=await refreshMenu();
      const next=repeatCart(order.items,categories);
      setCartNote(next.changed?pricesChanged(locale):"");
      setCart(next.cart);saveCart(next.cart,location.code);
      setCalculation(null);setCashLocation(null);clearCheckoutProgress(location.code);setTermsAccepted(false);
      updateDraft({pickupAt:"",comment:"",deliveryTimeMode:"ASAP",deliveryRequestedAt:""});
      navigate({name:"cart"});
    } catch(err){setError(errorText(err,locale))}
    finally {repeatBusy.current=false}
  }

  async function submitOrder() {
    if (!token || submitting || submitLock.current || !paymentMethods.includes(paymentMethod) || !calculation || !checkoutOpen || calculation.delivery_fee_minor !== quotedFee || cartLines.length !== availableCartLines.length) return;
    if (activeOrder && !allowConcurrentDevOrders) {
      setError(activeOrderExistsText(locale));
      replaceRoute({ name: "order", id: activeOrder.id });
      return;
    }
    const deliverySelected = fulfillmentType === "delivery";
    if (deliverySelected && (!draft.street.trim() || !draft.houseNumber.trim())) {
      setError(checkoutCopy(locale).nextAddress);
      return;
    }
    if (!deliverySelected && !data.runtime?.pickup_enabled) {
      setError(checkoutCopy(locale).pickupLocationClosed);
      return;
    }
    if (!deliverySelected && !pickupSlots?.slots.some(slot => slot.pickup_at === draft.pickupAt)) {
      setError(checkoutCopy(locale).pickupTimeRequired);
      return;
    }
    if (deliverySelected && !deliveryTimeReady) {
      setError(deliveryTimingCopy(locale).noTimes);
      return;
    }
    submitLock.current=true;
    setSubmitting(true);
    setError("");
    try {
      const calc = calculation;
      if (paymentMethod !== "crypto" && cashLocationRequired && !savedCityVerified && cashLocation?.status !== "VERIFIED") {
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
          delivery_time_mode: deliverySelected ? (scheduledDelivery ? "SCHEDULED" : "ASAP") : undefined,
          delivery_requested_at: deliverySelected && scheduledDelivery ? draft.deliveryRequestedAt : undefined,

          payment_method: paymentMethod,
          cash_location_challenge_id: paymentMethod !== "crypto" ? cashLocation?.id : undefined,
          terms_accepted: termsAccepted,
          terms_version: termsVersion,
          locale,
        },
        pendingIdempotencyKey(location.code),
      ), token);
      setCartNote("");
      updateDraft({pickupAt:"",comment:"",deliveryTimeMode:"ASAP",deliveryRequestedAt:""});
      clearCart(location.code);
      clearCheckoutProgress(location.code);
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
      if (code === "TERMINAL_UNAVAILABLE") {
        setData(current => current.runtime ? {...current, runtime: {...current.runtime, enabled_payments: current.runtime.enabled_payments.filter(method => method !== "terminal")}} : current);
      }
      if (["CALCULATION_EXPIRED","ITEM_UNAVAILABLE","INVALID_QUANTITY","PRICE_CHANGED","MENU_CHANGED"].includes(code)){
        setCalculation(null); clearCheckoutProgress(location.code);
        await refreshMenu().catch(()=>undefined);
      }
      if (!deliverySelected && (code === "PICKUP_SLOT_UNAVAILABLE" || code === "PICKUP_UNAVAILABLE")) {
        needsTimeChoice.current = true;
        setTermsAccepted(false);
        updateDraft({ pickupAt: "" });
        try {
          setPickupSlots(await withAuth((authToken) => api.pickupSlots(authToken), token));
          if (code === "PICKUP_UNAVAILABLE") {const runtime=await api.runtime();setData(current=>({...current,runtime}));}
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
      submitLock.current=false;
      setSubmitting(false);
    }
  }

  async function submitAddition(order: Order) {
    if (!token || adding.current || additionSubmitting || !additionSignature) return;
    if (!order.can_add_items) {
      setError(additionBlockedText(order, locale));
      return;
    }
    adding.current=true;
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
      adding.current=false;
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
		if (!token || !reservationLocation || !selectedReservation || reservationSubmitting || reservationLoading ||
			selectedReservation.date !== reservationDay || reservationAvailability?.guests !== reservationGuests ||
			!reservationAvailability.days.some(day => day.date === reservationDay && day.minutes.includes(selectedReservation.minute))) return;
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
      <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={cartQuantity} runtime={data.runtime} session={data.session} dayOffOverlayOpen={dayOffBlocked} onViewMenu={viewMenuDuringDayOff} location={location} onChoose={onChoose}>
        <PublicInformation route={route} locale={locale} support={data.runtime?.support_text || "@Tako_Lako_N"} />
      </Shell>
    );
  }

  const showCachedMenu = menuVisible && !!data.categories.length;
  if (loading && !data.runtime && !showCachedMenu) {
    return <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={0} location={location} onChoose={onChoose}><div className="state">{ui.loading}</div></Shell>;
  }

  if (!data.runtime && !showCachedMenu) {
    return (
      <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={0} location={location} onChoose={onChoose}>
        {devSandbox ? <DevSandboxUnavailable locale={locale} /> : <PublicBotLanding locale={locale} />}
      </Shell>
    );
  }

  const accountPrompt = loading
    ? <div className="state">{ui.loading}</div>
    : <OpenInTelegramCard locale={locale} />;
  const content =
    !token && !inCart && !menuVisible ? accountPrompt :
    route.name === "add" ? (
      routedOrder && routedOrder.menu_location_code !== location.code ? <div className="state">
        <a href={routeToHash({ name:"order", id:route.id })}>{ui.back}</a>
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
    ) : inCart ? (
      <>
        {cartNote && cartLines.length>0 && <div role="status" className="notice">{cartNote}</div>}
        <Cart lines={cartLines} itemLookup={itemLookup} locale={locale} onSetLine={setLine} onRemoveLine={removeCartLine}
          subtotal={subtotal} target={delivery && checkoutOpen && data.runtime?.flat_delivery_fee_minor && cartLines.length === availableCartLines.length ? threshold : 0} />
        {previewOnly ? <button className="secondary full" onClick={onChoose}>{ui.back}</button> : cartLines.length > 0 && !token ? accountPrompt :
        activeOrder && !allowConcurrentDevOrders ? <ActiveOrderLock order={activeOrder} locale={locale} /> : !!cartLines.length && cartLines.length === availableCartLines.length && <Checkout
        lines={availableCartLines}
        missingUsername={delivery && !!data.session && !data.session.username}
        draft={draft}
        calculation={calculation}
        subtotal={subtotal}
        total={total}
        checkoutOpen={checkoutOpen}
        checkoutClosedLabel={checkoutClosedText(data.runtime ?? undefined, locale, location)}
        locale={locale}
        fulfillmentType={fulfillmentType}
        deliveryEnabled={deliveryEnabled}
        pickupSlots={pickupSlots}
        slotError={slotError}
        onRetrySlots={() => setSlotRetry(value => value + 1)}
        deliverySlots={deliverySlots}
        deliveryTimingEnabled={deliveryTimingEnabled}
        canScheduleDelivery={canScheduleDelivery}
        scheduledDelivery={scheduledDelivery}
        deliveryTimeReady={deliveryTimeReady}
        pickupAddress={data.runtime?.pickup_address || location.address}
        pickupMap={data.runtime?.pickup_map_url || ""}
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
        onPaymentMethod={setPaymentMethod}
        onTermsAccepted={setTermsAccepted}
        onConfirmCashLocation={confirmCashLocation}
        onCalculate={calculate}
        signature={activeCalc.current}
        onSubmit={submitOrder}
      />}
      </>
    ) : route.name === "order" ? (
      <OrderScreen onRepeat={repeatOrder} order={fullOrderFromCache(data.orders, route.id)} locale={locale} onAdd={() => navigate({ name: "add", id: route.id })} />
    ) : route.name === "orders" ? (
      <Orders orders={data.orders} page={ordersPage} locale={locale} onLoadMore={loadMoreOrders} />
		) : route.name === "booking" ? (
			<Booking
				locale={locale}
				reservation={reservation}
				locations={reservationLocations}
				locationCode={reservationLocation}
				availability={reservationAvailability}
				guests={reservationGuests}
				day={reservationDay}
				selected={selectedReservation}
				loading={reservationLoading}
				submitting={reservationSubmitting}

				onGuests={(guests) => {
					setReservationLoading(true);
					setReservationGuests(guests);
					setSelectedReservation(null);
					setReservationIdempotencyKey("");
				}}
				onDay={(day) => { setReservationDay(day); setSelectedReservation(null); }}
				onSelect={(date, minute) => { setSelectedReservation({ date, minute }); setReservationIdempotencyKey(""); }}
				onSubmit={submitReservation}
				onCancel={cancelCurrentReservation}
			/>
    ) : (
      <>
        {delivery && checkoutOpen && <div className="fee-progress">{deliveryTerms(locale,data.runtime)}</div>}
        <Menu preview={previewOnly} categories={data.categories} cart={cart} locale={locale} onSetLine={setLine} />
        {route.name === "dish" && <Dish preview={previewOnly} key={route.id} item={itemLookup.get(route.id)} line={cart.lines[route.id]} onSetLine={setLine} locale={locale} />}
      </>
    );

  return (
    <Shell locale={locale} route={route} onLocale={updateLocale} cartQuantity={cartQuantity} runtime={data.runtime} session={data.session} dayOffOverlayOpen={dayOffBlocked} onViewMenu={viewMenuDuringDayOff} location={location} onChoose={onChoose}>
      {error && (
        <div className="notice error">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}
      {route.name === "menu" && data.runtime && !data.session && !devSandbox && <OpenInTelegramCard locale={locale} />}
      {content}
      {cartQuantity > 0 && menuVisible && (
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

}

function backToApp() {
  if (window.history.state?.inApp && window.location.hash) window.history.back();
  else replaceRoute({ name:"menu" });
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
  if (devSandbox) {
    return (
      <section className="telegram-open-card">
        <div>
          <strong>Tako Lako · DEV</strong>
          <p>{locale === "ru" ? "В Telegram отправьте боту /dev и откройте тестовое приложение."
            : locale === "sr" ? "Pošaljite /dev botu na Telegramu i otvorite testnu aplikaciju."
            : "Send /dev to the Telegram bot and open the test app."}</p>
        </div>
        <a className="telegram-button compact" href="https://t.me/TakoLako_main_bot">{copy.openBot}</a>
      </section>
    );
  }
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
  cartQuantity,
  runtime,
  session,
  dayOffOverlayOpen = false,
  onViewMenu,
  location,
  onChoose,
  onLocale,
}: {
  children: React.ReactNode;
  locale: Locale;
  route: Route;
  cartQuantity: number;
  runtime?: AppData["runtime"];
  session?: Session | null;
  dayOffOverlayOpen?: boolean;
  onViewMenu?: () => void;
  location?: RestaurantLocation;
  onChoose?: () => void;
  onLocale: (locale: Locale) => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const copy = clientCopy(locale);
  const primary = route.name === "menu" || route.name === "dish" || route.name === "booking";
  useEffect(() => {
    if (!moreOpen) return;
    const back = telegram()?.BackButton;
    if (!back) return;
    const close = () => setMoreOpen(false);
    back.onClick(close);
    return () => back.offClick(close);
  }, [moreOpen]);
  useEffect(() => setMoreOpen(false), [route]);
  const noServices = runtime?.accepting_orders && !runtime.pickup_enabled && !runtime.delivery_enabled;
  const showClosedBanner = route.name !== "booking" && runtime && (!runtime.accepting_orders || noServices) && !dayOffOverlayOpen;
  const delivery = location?.code === "delivery";
  const branchHoliday = !delivery && location && isLocationDayOff(runtime) ? location : undefined;
  const active = route.name === "booking" ? "booking" : delivery ? "delivery" : "pickup";
  return (
    <div className={dayOffOverlayOpen ? "app-shell is-day-off-blocked" : "app-shell"}>
      <header className="app-header" inert={dayOffOverlayOpen}>
        <div className="top-row">
          <button className="header-main" onClick={primary ? onChoose : backToApp} aria-label={copy.back}>
            <Icon name="arrow-left" size={20} />
            <span>Tako Lako</span>
          </button>
          <div className="header-actions">
            <Language locale={locale} onLocale={onLocale}/>
            {!delivery && <a href="#/orders" aria-label={t(locale, "orders")}><Icon name="receipt" size={21}/></a>}
            {route.name !== "booking" && <a href="#/cart" aria-label={t(locale, "cart")}>
              <Icon name="cart" size={21}/>
              {cartQuantity > 0 && <small>{cartQuantity}</small>}
            </a>}
            <button className="client-more-trigger" type="button" aria-label={locale === "ru" ? "Ещё" : locale === "sr" ? "Još" : "More"} aria-expanded={moreOpen} onClick={() => setMoreOpen(open => !open)}><Icon name="more" size={20} /></button>
          </div>
        </div>
        {primary && <ServiceTabs locale={locale} active={active} />}
        {showClosedBanner && (branchHoliday
          ? <div className="closed-banner branch-day-banner" role="status">
            <Icon name="location" size={20} />
            <strong>{locationDayOffTitle(branchHoliday, locale)}</strong>
          </div>
          : <div className="closed-banner">{delivery && !runtime.delivery_enabled ? services(locale).closed : noServices ? checkoutCopy(locale).pickupLocationClosed : checkoutClosedText(runtime, locale)}</div>)}
        {isOwnerTelegramId(session?.telegram_user_id) && <OwnerRoleSwitch activeRole="CLIENT" locale={locale} />}
      </header>
		{moreOpen && createPortal(
			<div className="client-popover-layer" onClick={() => setMoreOpen(false)}>
				<div className="client-more-menu" role="menu" onClick={(event) => event.stopPropagation()}>
					<ProfileBadge session={session} />
          <a role="menuitem" href="#/orders">{t(locale,"orders")}</a>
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
      {dayOffOverlayOpen && onViewMenu && <DayOffOverlay locale={locale} runtime={runtime} onViewMenu={onViewMenu} location={branchHoliday} />}
    </div>
  );
}

function DayOffOverlay({ locale, runtime, onViewMenu, location }: {
  locale: Locale;
  runtime?: AppData["runtime"];
  onViewMenu: () => void;
  location?: RestaurantLocation;
}) {
  const title = location ? locationDayOffTitle(location, locale) : dayOffTitle(runtime, locale);

  return (
    <div className="day-off-overlay" role="dialog" aria-modal="true" aria-labelledby="day-off-title">
      <section className={location ? "day-off-card branch-day-card" : "day-off-card"}>
        {location
          ? <span className="branch-day-address"><Icon name="location" size={18} />{location.address}</span>
          : <span className="day-off-kicker">Tako Lako</span>}
        <h1 id="day-off-title">{title}</h1>
        <p>{location ? (locale === "ru" ? "Заказы не принимаем." : locale === "sr" ? "Ne primamo porudžbine." : "We’re not taking orders.") : t(locale, "dayOffMessage")}</p>
        <div className="day-off-actions">
          <button className="primary full" autoFocus type="button" onClick={onViewMenu}>{locale==="ru" ? "Понятно" : locale==="sr" ? "U redu" : "OK"}</button>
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

function Menu({ preview, categories, cart, locale, onSetLine }: { preview: boolean; categories: AppData["categories"]; cart: CartState; locale: Locale; onSetLine: (item: MenuItem, quantity: number) => void }) {
  const copy = clientCopy(locale);
  const [comboIndex, setComboIndex] = useState(0);
  const comboCategory = categories.find(category => isComboCategory(category.id) || /^(комбо|combo|kombo)/i.test(category.title));
  const regularCategories = categories.filter(category => category !== comboCategory);
  const specials = regularCategories.flatMap(group=>group.items).filter(item=>item.discount_percent>0);
  const groups = [
    ...(comboCategory?.items.length ? [{ key:"combo", title:comboCategory.title, items:comboCategory.items, combo:true }] : []),
    ...(specials.length ? [{key:"offers",title:locale==="ru"?"Акции":locale==="sr"?"Akcije":"Offers",items:specials,combo:false}] : []),
    ...regularCategories.map(group=>({key:group.id,title:group.title,items:group.items.filter(item=>!item.discount_percent),combo:false})),
  ].filter(group=>group.items.length);
  if(!groups.length) return <div className="state">{locale==="ru"?"Меню пока пусто":locale==="sr"?"Meni je prazan":"Menu is empty"}</div>;
  return (
    <div className="page menu-page">
      <CategoryBar groups={groups} label={t(locale,"menu")} />
      <section className="menu-section">
        {groups.map(({ key, title, items, combo }) => (
          <section className="menu-group" id={"section-"+key} key={key}>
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
                {items.map((item, visualIndex) => {
                  const qty = cart.lines[item.id]?.quantity || 0;
                  const minQuantity = itemMinQuantity(item);
                  const { description } = splitRecommendationDescription(item.description);
                  return (
                    <article className={`${qty > 0 ? "dish-card in-cart" : "dish-card"}${combo ? " combo-card" : ""}`} key={item.id}>
                      <DishVisual item={item} visualIndex={visualIndex} locale={locale} showBadge={false} priority={key===groups[0].key && visualIndex===0} />
                      <div className="dish-body">
                        <button className="link-title" onClick={() => navigate({ name: "dish", id: item.id })}>
                          {item.title}
                        </button>
                        {combo ? (
                          <div className="combo-contents">
                            <ul>{description.split(" • ").map((part) => {
                              const [quantity, name] = part.split(" × ");
                              if (!name) return <li key={part}>{part}</li>;
                              return <li key={part}><b>{quantity}×</b><span>{name}</span></li>;
                            })}</ul>
                          </div>
                        ) : <p>{description}</p>}
                        <div className="meta-row">
                          <span>{localizedWeightText(item.weight_text, locale)}</span>
                          <MenuPrice item={item} />
                        </div>
                        {!preview && <div className="row-actions">
                          {qty > 0 ? (
                            <Qty value={qty} locale={locale} onMinus={() => onSetLine(item, qty <= minQuantity ? 0 : qty - 1)} onPlus={() => onSetLine(item, qty + 1)} />
                          ) : (
                            <button className="primary add-only" onClick={() => onSetLine(item, minQuantity)}>
                              {copy.addToCart}{minQuantity > 1 ? ` · ${minQuantity} ${copy.unitShort}` : ""}
                            </button>
                          )}
                        </div>}
                      </div>
                    </article>
                  );
                })}
            </div>
            {combo && items.length > 1 && (
              <div className="combo-pages">
                {items.map((item, index) => (
                  <button
                    key={item.id}
                    aria-current={index === comboIndex} className={index === comboIndex ? "active" : ""}
                    type="button"
                    aria-label={copy.combo(index + 1)}
                    onClick={() => {
                      const strip = document.getElementById("combo-strip");
                      const card = strip?.children[index] as HTMLElement | undefined;
                      if (strip && card) strip.scrollTo({ left: card.offsetLeft - (strip.firstElementChild as HTMLElement).offsetLeft, behavior: "smooth" });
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
          {calculation?.order_total_minor != null && <strong aria-live="polite">{t(locale,"total")} · {money(calculation.order_total_minor)}</strong>}
        </div>
        <button className="primary full" disabled={!order.can_add_items || submitting || !lines.length || !calculation} onClick={() => void onSubmit(order)}>
          {submitting ? "..." : `${copy.addToOrder} · ${money(amount)}`}
        </button>
      </div>
    </div>
  );
}

function Dish({ preview, item, line, locale, onSetLine }: { preview: boolean; item?: MenuItem; line?: CartLine; locale: Locale; onSetLine: (item: MenuItem, quantity: number) => void }) {
  const [qty, setQty] = useState(line?.quantity || (item ? itemMinQuantity(item) : 1));
  if (!item) return <EmptyState title={clientCopy(locale).dishNotFound} locale={locale} />;
  const minQuantity = itemMinQuantity(item);
  const { description } = splitRecommendationDescription(item.description);
  return (
    <Sheet title={item.title} onDismiss={backToApp} locale={locale}>
    <div className="dish-page">
      <DishVisual item={item} visualIndex={2} locale={locale} hero showBadge={false} />
      <h1>{item.title}</h1>
      <div className="meta-row"><span>{localizedWeightText(item.weight_text, locale)}</span><MenuPrice item={item} /></div>
      {description && <p className="lead">{description}</p>}
      {item.allergen_text && <p>{locale==="ru"?"Аллергены":locale==="sr"?"Alergeni":"Allergens"} · {item.allergen_text}</p>}
      {!preview && <div className="bottom-action">
        <Qty value={qty} min={minQuantity} locale={locale} onMinus={() => setQty(Math.max(minQuantity, qty - 1))} onPlus={() => setQty(Math.min(99, qty + 1))} />
        <button className="primary" onClick={() => {
          onSetLine(item, qty);
          backToApp();
        }}>
          {line ? (locale==="ru"?"Сохранить":locale==="sr"?"Sačuvaj":"Save") : t(locale, "add")} · {money(item.price_minor * qty)}
        </button>
      </div>}
    </div></Sheet>
  );
}

function DishVisual({
  item,
  visualIndex,
  locale,
  hero = false,
  priority = false,
  showBadge = true,
}: {
  item: MenuItem;
  visualIndex: number;
  locale: Locale;
  hero?: boolean;
  priority?: boolean;
  showBadge?: boolean;
}) {
  const src = menuPhotoURL(item.photo_path, item.version);
  const srcSet = menuPhotoSrcSet(item);
  const dimensions = menuPhotoDimensions(item, hero);
  const portraitPhoto = item.id === borjomiMenuItemID;
  const className = `${hero ? "hero-art" : "dish-art"} art-${visualIndex % 6}${src ? " has-photo" : ""}${portraitPhoto ? " portrait-photo" : ""}`;
  const content = (
    <>
      {src && (
        <img
          className="dish-photo"
          src={src}
          srcSet={srcSet}
          sizes={hero || isComboCategory(item.category_id) ? "(max-width: 720px) 100vw, 720px" : "(max-width: 720px) 45vw, 220px"}
          width={dimensions?.width}
          height={dimensions?.height}
          alt=""
          loading={hero || priority ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={hero || priority ? "high" : undefined}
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
  return <div className={className}>{content}</div>;
}

function pricesChanged(locale:Locale) {
  return locale==="ru"?"Состав или цены изменились. Проверьте корзину.":locale==="sr"?"Sastav ili cene su promenjeni. Proverite korpu.":"Items or prices changed. Check your cart.";
}

function EmptyState({title,locale}:{title:string;locale:Locale}) {
  return <div className="state empty"><span>{title}</span><a className="primary" href="#/menu">{locale==="ru"?"В меню":locale==="sr"?"Na meni":"View menu"}</a></div>;
}

function Cart({lines, itemLookup, locale, onSetLine, onRemoveLine, subtotal, target}:{
  subtotal: number;
  target: number;
  lines: CartLine[];
  itemLookup: Map<string,MenuItem>;
  locale: Locale;
  onSetLine(item:MenuItem,quantity:number): void;
  onRemoveLine(id:string):void;
}) {
  const copy=clientCopy(locale);
  if(!lines.length) return <EmptyState title={copy.emptyCart} locale={locale}/>;
  const left = target - subtotal;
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
                {item && <span>{line.quantity} × {money(line.unitPriceMinor)}</span>}
                {isUnavailable && <span className="danger-text">{copy.unavailable}</span>}
              </div>
              {item && (
                <Qty value={line.quantity} locale={locale} onMinus={() => onSetLine(item, line.quantity <= itemMinQuantity(item) ? 0 : line.quantity - 1)} onPlus={() => onSetLine(item, line.quantity + 1)} />
              )}
                <button className="trash-button" type="button" aria-label={(locale==="ru"?"Удалить":locale==="sr"?"Ukloni":"Remove")+" "+line.title} onClick={() => onRemoveLine(line.itemId)}>
                  <Icon name="trash" size={18} />
                </button>
            </div>
          );
        })}
      </div>
      <a href="#/menu" className={target > 0 ? (left > 0 ? "delivery-goal" : "delivery-goal done") : "continue-order"}>
        {target > 0 && <div role="status" aria-atomic="true">
          <Icon name={left > 0 ? "delivery" : "check"} size={24}/>
          {left > 0 ? <span>{services(locale).left}<strong>{money(left)}</strong></span> :
            <strong>{locale==="ru"?"Доставка бесплатна":locale==="sr"?"Besplatna dostava":"Free delivery"}</strong>}
          <progress aria-hidden="true" value={Math.min(subtotal,target)} max={target}/>
        </div>}
        <span><Icon name="plus" size={18}/>{locale==="ru"?"Добавить блюда":locale==="sr"?"Dodaj jela":"Add dishes"}</span>
      </a>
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
  missingUsername,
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
  slotError,
  onRetrySlots,
  deliverySlots,
  deliveryTimingEnabled,
  canScheduleDelivery,
  scheduledDelivery,
  deliveryTimeReady,
  pickupAddress,
  pickupMap,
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
  onPaymentMethod,
  onTermsAccepted,
  onConfirmCashLocation,
  onCalculate,
  signature,
  onSubmit,
}: {
  lines: CartLine[];
  missingUsername: boolean;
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
  slotError: string;
  onRetrySlots(): void;
  deliverySlots: DeliverySlots | null;
  deliveryTimingEnabled: boolean;
  canScheduleDelivery: boolean;
  scheduledDelivery: boolean;
  deliveryTimeReady: boolean;
  pickupAddress: string;
  pickupMap: string;
  pickupEnabled: boolean;
  paymentMethod: CheckoutMethod;
  paymentMethods: Array<CheckoutMethod>;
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
  onPaymentMethod: (method: CheckoutMethod) => void;
  onTermsAccepted: (accepted: boolean) => void;
  onConfirmCashLocation: () => Promise<void>;
  onCalculate: () => Promise<Calculation | null>;
  signature: string;
  onSubmit: () => Promise<void>;
}) {
  const [timeOpen,setTimeOpen]=useState(false);
  const [deliveryTimeOpen, setDeliveryTimeOpen] = useState(false);
  const [asapChosen, setAsapChosen] = useState(false);
  const [blurred,setBlurred]=useState({street:false,houseNumber:false});
  const [calculationError,setCalculationError]=useState("");
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    setCalculationError("");
    if (!signature || !checkoutOpen || calculation || (fulfillmentType==="delivery" ? !deliveryEnabled || !deliveryTimeReady : !pickupEnabled)) return;
    let alive=true;
    const timer=setTimeout(()=>void onCalculate().catch(error=>{if(alive)setCalculationError(errorText(error,locale))}),180);
    return ()=>{alive=false;clearTimeout(timer)};
  }, [signature,attempt,checkoutOpen,deliveryEnabled,deliveryTimingEnabled,deliveryTimeReady,pickupEnabled,fulfillmentType,calculation]);

  const deliverySelected = fulfillmentType === "delivery";
  const locationRequired = paymentMethod !== "crypto" && cashLocationRequired;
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
  const checkoutTotal = calculation?.total_minor ?? total;
  const deliverySubtotal = calculation?.subtotal_minor ?? subtotal;

  const fulfillmentAvailable = deliverySelected ? deliveryEnabled : pickupEnabled;
  const addressReady = !deliverySelected || Boolean(draft.street.trim() && draft.houseNumber.trim());
  const pickupTimeReady = deliverySelected || (pickupEnabled && !!pickupSlots?.slots.some(slot=>slot.pickup_at===draft.pickupAt));
  const pickupLocationReady = deliverySelected || pickupEnabled;
  const availableDeliverySlots = deliverySlots?.slots.filter(slot => slot.available) ?? [];
  const selectedDeliverySlot = availableDeliverySlots.find(slot => slot.target_at === draft.deliveryRequestedAt);
  const deliveryTimeHint = slotError || (!deliverySlots ? timingCopy.loadingTimes
    : scheduledDelivery && availableDeliverySlots.length ? timingCopy.chooseTime : timingCopy.noTimes);
  const canSubmit = !!calculation && paymentMethods.includes(paymentMethod) && checkoutOpen && !submitting && fulfillmentAvailable && addressReady && locationVerified && pickupLocationReady && pickupTimeReady && deliveryTimeReady && termsAccepted;
  const checkoutHint = !checkoutOpen
    ? checkoutClosedLabel
    : !fulfillmentAvailable
      ? checkoutClosedLabel
      : !addressReady
      ? copy.nextAddress
      : !pickupLocationReady
        ? copy.pickupLocationClosed
      : !pickupTimeReady
        ? copy.nextPickupTime
        : !deliveryTimeReady
          ? deliveryTimeHint
          : !locationVerified
            ? copy.nextLocation
            : !termsAccepted
              ? copy.nextTerms
              : copy.readyToOrder;
  if (!lines.length) return <div className="state">{t(locale, "emptyCart")}</div>;
  return (
    <div className="page narrow checkout-page">
      <div className="form checkout-section checkout-primary-section checkout-stage">
        <strong>{deliverySelected ? copy.deliveryTitle : copy.pickupTitle}</strong>
        {deliverySelected && deliveryEnabled && (
          <>
            <div className="address-grid main-address-grid">
              <label>
                <span>{t(locale, "street")}</span>
                <input value={draft.street} aria-invalid={blurred.street && !draft.street.trim()} onBlur={()=>setBlurred(current=>({...current,street:true}))} maxLength={90} autoComplete="street-address" onChange={(event) => onDraft({ street: event.target.value })} />
                {blurred.street && !draft.street.trim() && <small className="danger-text">{locale==="ru"?"Заполните поле":locale==="sr"?"Obavezno polje":"Required"}</small>}
              </label>
              <label>
                <span>{t(locale, "houseNumber")}</span>
                <input value={draft.houseNumber} aria-invalid={blurred.houseNumber && !draft.houseNumber.trim()} onBlur={()=>setBlurred(current=>({...current,houseNumber:true}))} maxLength={16} autoComplete="address-line2" onChange={(event) => onDraft({ houseNumber: event.target.value })} />
                {blurred.houseNumber && !draft.houseNumber.trim() && <small className="danger-text">{locale==="ru"?"Заполните поле":locale==="sr"?"Obavezno polje":"Required"}</small>}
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
        {slotError && (
          <button type="button" className="secondary" onClick={onRetrySlots}>
            {slotError} · {locale === "ru" ? "Повторить" : locale === "sr" ? "Pokušaj ponovo" : "Retry"}
          </button>
        )}
        {deliverySelected && deliveryEnabled && deliveryTimingEnabled && checkoutOpen && !slotError && (
          <section className="delivery-timing" aria-label={timingCopy.title}>
            <div className="delivery-timing-head"><strong>{timingCopy.title}</strong></div>
            {canScheduleDelivery ? (
              <div className="time-actions">
                <button type="button" className={asapChosen && !scheduledDelivery && !deliveryTimeOpen ? "active" : ""}
                  aria-pressed={asapChosen && !scheduledDelivery && !deliveryTimeOpen}
                  onClick={() => {
                    setAsapChosen(true);
                    onDraft({ deliveryTimeMode: "ASAP", deliveryRequestedAt: "" });
                  }}>{timingCopy.asap}</button>
                <button type="button" className={scheduledDelivery || deliveryTimeOpen ? "active" : ""}
                  aria-haspopup="dialog" aria-expanded={deliveryTimeOpen}
                  disabled={!availableDeliverySlots.length} onClick={() => setDeliveryTimeOpen(true)}>
                  {selectedDeliverySlot && scheduledDelivery ? `${timingCopy.by} ${selectedDeliverySlot.label}` : timingCopy.chooseTime}
                  <Icon name="chevron-down" size={14} />
                </button>
              </div>
            ) : <strong>{timingCopy.asap}</strong>}
            {deliveryTimeReady && !scheduledDelivery && deliverySlots?.asap &&
              <small>{deliveryQueuePositionText(deliverySlots.asap.queue_position, locale, true)}</small>}
            {!deliveryTimeReady && <small role="status">{deliveryTimeHint}</small>}
            {deliveryTimeOpen && canScheduleDelivery && (
              <Sheet title={timingCopy.today} locale={locale} onDismiss={() => setDeliveryTimeOpen(false)}>
                <h2>{timingCopy.today}</h2>
                {availableDeliverySlots.length ? <div className="time-grid">
                  {availableDeliverySlots.map(slot => <button key={slot.target_at} type="button"
                    className={selectedDeliverySlot?.target_at === slot.target_at ? "active" : ""}
                    aria-pressed={selectedDeliverySlot?.target_at === slot.target_at}
                    onClick={() => {
                      onDraft({ deliveryTimeMode: "SCHEDULED", deliveryRequestedAt: slot.target_at });
                      setDeliveryTimeOpen(false);
                    }}>{slot.label}</button>)}
                </div> : <p role="status">{deliveryTimeHint}</p>}
              </Sheet>
            )}
          </section>
        )}
        {!deliverySelected && pickupEnabled && (
          <section className="pickup-checkout" aria-label={copy.pickupTitle}>
            {pickupMap ? <a className="pickup-link" href={pickupMap} target="_blank" rel="noreferrer"><Icon name="location" size={18}/>{pickupAddress}<Icon name="chevron-right" size={16}/></a> : <strong>{pickupAddress}</strong>}
            {checkoutOpen && !slotError && (pickupSlots?.slots.length ? <>
              {!draft.pickupAt && <span role="alert" className="danger-text">{copy.nextPickupTime}</span>}
              <div className="time-actions">
                <button type="button" className={draft.pickupAt===pickupSlots.slots[0].pickup_at?"active":""} onClick={()=>onDraft({pickupAt:pickupSlots.slots[0].pickup_at})}>
                  {copy.nearest} · {pickupSlots.slots[0].label}
                </button>
                <button className={draft.pickupAt && draft.pickupAt!==pickupSlots.slots[0].pickup_at?"active":""} type="button" onClick={()=>setTimeOpen(true)}>
                  {draft.pickupAt && draft.pickupAt!==pickupSlots.slots[0].pickup_at ? formatPickupTime(draft.pickupAt) : locale==="ru"?"Другое время":locale==="sr"?"Drugo vreme":"Other time"} <Icon name="chevron-down" size={14}/>
                </button>
              </div>
              {timeOpen && <Sheet title={copy.pickupTimeTitle} locale={locale} onDismiss={()=>setTimeOpen(false)}>
                <h2>{copy.pickupTimeTitle}</h2>
                <div className="time-grid">{pickupSlots.slots.map(slot=>
                  <button key={slot.pickup_at} type="button" className={slot.pickup_at===draft.pickupAt?"active":""} onClick={()=>{onDraft({pickupAt:slot.pickup_at});setTimeOpen(false)}}>{slot.label}</button>)}</div>
              </Sheet>}
            </> : <div role="status">{pickupSlots ? copy.noPickupSlots : copy.loadingPickupSlots}</div>)}
          </section>
        )}
        {missingUsername && <small>{locale==="ru"?"Чтобы курьер мог написать вам напрямую, добавьте @username в настройках Telegram и заново откройте приложение.":locale==="sr"?"Za direktnu poruku dostavljača, dodajte @username u Telegramu i ponovo otvorite aplikaciju.":"To let the courier message you directly, set a Telegram @username and reopen the app."}</small>}
        <label className="order-comment">
          <strong>{t(locale,"comment")}</strong>
          <textarea rows={2} value={draft.comment} aria-label={t(locale,"comment")} maxLength={300} placeholder={copy.commentPlaceholder} onChange={event=>onDraft({comment:event.target.value})}/>
          <small>{locale==="ru"?"При аллергии уточните состав у ресторана.":locale==="sr"?"Ako imate alergiju, proverite sastav sa restoranom.":"For allergies, confirm ingredients with the restaurant."}</small>
        </label>
      </div>
      <section className="checkout-section checkout-confirm-section">
        <div className="pay-row"><strong>{copy.paymentTitle}</strong>
          {paymentMethods.length===1 ? <span>{paymentMethodTitle(paymentMethods[0],locale)}</span> :
           paymentMethods.length ? <div className="payment-selector" role="group" aria-label={copy.paymentTitle}>
             {paymentMethods.map(method => <button type="button" key={method} aria-pressed={method === paymentMethod} disabled={submitting} onClick={() => onPaymentMethod(method)}>
               {paymentMethodTitle(method, locale)}
             </button>)}
           </div> :
           <span className="danger-text">{locale==="ru"?"Оплата недоступна":locale==="sr"?"Plaćanje nije dostupno":"Payment unavailable"}</span>}
        </div>
        {paymentMethod==="crypto" && <p>{copy.cryptoNotice}</p>}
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
        {deliverySelected && <Totals subtotal={deliverySubtotal} total={checkoutTotal} locale={locale} delivery/>}
        {calculationError && <button className="secondary" onClick={()=>retry(n=>n+1)}>{calculationError} ↻</button>}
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
      <div className="checkout-action-bar">
        {!canSubmit && !submitting && checkoutHint!==copy.readyToOrder && <small aria-live="polite">{checkoutHint}</small>}
        <button className="primary full" disabled={!canSubmit} onClick={onSubmit}>
          {submitting ? "…" : (paymentMethod==="crypto"?copy.placeCryptoTestOrder : locale==="ru"?"Заказать":locale==="sr"?"Poruči":"Place order")+" · "+money(checkoutTotal)}
        </button>
      </div>
    </div>
  );
}

function deliveryTimingCopy(locale: Locale) {
  return {
    ru: {
      title: "Время доставки",
      asap: "Как можно скорее",
      chooseTime: "Выбрать время",
      today: "Доставка сегодня",
      by: "К",
      loadingTimes: "Загружаем время…",
      noTimes: "Сегодня свободного времени больше нет",
      kitchenSetsTime: "После оформления кухня назначит время готовности и сообщит вам.",
    },
    sr: {
      title: "Vreme dostave",
      asap: "Što pre",
      chooseTime: "Izaberi vreme",
      today: "Dostava danas",
      by: "Oko",
      loadingTimes: "Učitavamo termine…",
      noTimes: "Danas više nema slobodnih termina",
      kitchenSetsTime: "Nakon poručivanja kuhinja će odrediti vreme pripreme i obavestiti vas.",
    },
    en: {
      title: "Delivery time",
      asap: "As soon as possible",
      chooseTime: "Choose a time",
      today: "Delivery today",
      by: "By",
      loadingTimes: "Loading times…",
      noTimes: "There are no available times left today",
      kitchenSetsTime: "After checkout, the kitchen will set the preparation time and let you know.",
    },
  }[locale];
}

function checkoutCopy(locale: Locale) {
  const copy = {
    ru: {
      commentPlaceholder: "Например: позвоните за 5 минут",
      nextAddress: "Заполните улицу и номер",
      nextLocation: "Следующий шаг: геолокация",
      nextPickupTime: "Выберите время самовывоза",
      nextTerms: "Примите условия",
      readyToOrder: "Всё готово",
      deliveryTitle: "Доставка",
      entranceDeliveryNote: "Доставка до подъезда — пожалуйста, встретьте курьера у входа.",
      pickupTitle: "Самовывоз",
      pickupLocationClosed: "Самовывоз временно закрыт",
      pickupTimeTitle: "Когда вы заберёте заказ?",
      nearest: "Ближайшее",
      noPickupSlots: "Сегодня свободных времён больше нет",
      loadingPickupSlots: "Загружаем свободное время…",
      pickupTimeRequired: "Выберите время самовывоза",
      paymentTitle: "Способ оплаты",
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
      cashLocationRequired: "Подтвердите местоположение",
      locationVerifiedTitle: "Местоположение подтверждено",
      locationPendingTitle: "Ожидаем геолокацию",
      locationRejectedTitle: "Местоположение не подтверждено",
      locationExpiredTitle: "Проверка истекла",
      locationDefaultTitle: "Проверим зону доставки",
      locationVerifiedText: "Местоположение подтверждено",
      locationDistance: (distance: string) => ` · ${distance} от ресторана`,
      locationPendingText: "Открылся бот? Нажмите там кнопку геолокации. Если кнопки нет — отправьте /share.",
      locationExpiredText: "Повторите проверку перед оформлением заказа.",
      locationOutsideText: (distance: string) => `Оплата наличными доступна в радиусе ${distance} от ресторана.`,
      locationInaccurateText: "Геолокация неточная. Повторите проверку у окна или на улице.",
      locationNotConfiguredText: "Оплата наличными временно недоступна: ресторан ещё не настроил точку.",
      locationDefaultText: "Убедимся, что вы в Нови-Саде и сможем привезти заказ. Точные координаты не сохраняем.",
    },
    sr: {
      commentPlaceholder: "Na primer: pozovite 5 minuta ranije",
      nextAddress: "Unesite ulicu i broj",
      nextLocation: "Sledeće: potvrdite lokaciju",
      nextPickupTime: "Izaberite vreme preuzimanja",
      nextTerms: "Prihvatite uslove",
      readyToOrder: "Sve je spremno",
      deliveryTitle: "Dostava",
      entranceDeliveryNote: "Dostava je do ulaza — molimo vas da sačekate kurira ispred.",
      pickupTitle: "Lično preuzimanje",
      pickupLocationClosed: "Preuzimanje je privremeno zatvoreno",
      pickupTimeTitle: "Kada preuzimate porudžbinu?",
      nearest: "Najranije",
      noPickupSlots: "Danas više nema slobodnih termina",
      loadingPickupSlots: "Učitavamo slobodne termine…",
      pickupTimeRequired: "Izaberite vreme preuzimanja",
      paymentTitle: "Način plaćanja",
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
      cashLocationRequired: "Potvrdite lokaciju",
      locationVerifiedTitle: "Lokacija je potvrđena",
      locationPendingTitle: "Čekamo geolokaciju",
      locationRejectedTitle: "Lokacija nije potvrđena",
      locationExpiredTitle: "Provera je istekla",
      locationDefaultTitle: "Provera zone dostave",
      locationVerifiedText: "Lokacija je potvrđena",
      locationDistance: (distance: string) => ` · ${distance} od restorana`,
      locationPendingText: "Bot se otvorio? Pritisnite tamo dugme za geolokaciju. Ako dugmeta nema, pošaljite /share.",
      locationExpiredText: "Ponovite proveru pre slanja porudžbine.",
      locationOutsideText: (distance: string) => `Plaćanje gotovinom je dostupno u krugu od ${distance} od restorana.`,
      locationInaccurateText: "Geolokacija nije dovoljno precizna. Ponovite proveru pored prozora ili napolju.",
      locationNotConfiguredText: "Plaćanje gotovinom trenutno nije dostupno: restoran još nije podesio lokaciju.",
      locationDefaultText: "Proverićemo da ste u Novom Sadu i da možemo da dostavimo porudžbinu. Tačne koordinate ne čuvamo.",
    },
    en: {
      commentPlaceholder: "For example: call 5 minutes before",
      nextAddress: "Enter the street and house number",
      nextLocation: "Next: confirm location",
      nextPickupTime: "Choose a pickup time",
      nextTerms: "Accept the terms",
      readyToOrder: "Ready to order",
      deliveryTitle: "Delivery",
      entranceDeliveryNote: "Delivery is to the building entrance — please meet the courier outside.",
      pickupTitle: "Pickup",
      pickupLocationClosed: "Pickup temporarily closed",
      pickupTimeTitle: "When will you collect the order?",
      nearest: "Earliest",
      noPickupSlots: "There are no pickup times left today",
      loadingPickupSlots: "Loading available times…",
      pickupTimeRequired: "Choose a pickup time",
      paymentTitle: "Payment method",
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
      cashLocationRequired: "Confirm your location",
      locationVerifiedTitle: "Location confirmed",
      locationPendingTitle: "Waiting for geolocation",
      locationRejectedTitle: "Location not confirmed",
      locationExpiredTitle: "Verification expired",
      locationDefaultTitle: "Check delivery area",
      locationVerifiedText: "Location confirmed",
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
    if (locale === "sr") return "Za porudžbinu Telegram potvrđuje da se nalazite u Novom Sadu. Tačne koordinate se ne čuvaju.";
    if (locale === "en") return "For your order, Telegram confirms that you are in Novi Sad. Exact coordinates are not stored.";
    return "Для заказа Telegram подтвердит, что вы находитесь в Нови Саде. Точные координаты не сохраняются.";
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
  if(location?.code==="delivery" && !runtime?.delivery_enabled) return services(locale).closed;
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

function OrderScreen({ order, locale, onAdd, onRepeat }: { onRepeat(order: Order): void; order?: Order; locale: Locale; onAdd: () => void }) {
  const copy = clientCopy(locale);
  if (!order) return <div className="state">{copy.orderLoading}</div>;
  return (
    <div className="page narrow order-page">
      <div className="order-status">
        <Icon name="check" size={22} />
        <div>
          <small>#{order.public_number}</small>
          <h1>{localizedStatus(order, locale)}</h1>
        </div>
      </div>
      {!isTerminalOrderStatus(order.fulfillment_status) && (
        <div className="panel-list order-destination">
          {order.fulfillment_type === "pickup" ?
            <><strong>{order.pickup_address}</strong>
            <span>{order.fulfillment_status === "READY_FOR_PICKUP"
              ? (locale==="ru" ? "Назовите номер заказа на кассе" : locale==="sr" ? "Recite broj porudžbine na kasi" : "Give your order number at the counter")
              : (locale==="ru" ? "Сообщим, когда можно забрать" : locale==="sr" ? "Javićemo kada bude spremno" : "We’ll let you know when it’s ready")}</span></> :
            <><strong>{order.address}</strong>{order.fulfillment_status === "OUT_FOR_DELIVERY" && (
              <span>{locale === "ru" ? "Ожидайте курьера" : locale === "sr" ? "Sačekajte kurira" : "Wait for the courier"}</span>
            )}</>}
        </div>
      )}
      {order.fulfillment_type === "delivery" && order.delivery_time_mode === "SCHEDULED" && order.delivery_requested_at && (
        <div className="notice delivery-order-timing">
          <strong>{deliveryTimingCopy(locale).title} · {deliveryTimingCopy(locale).by} {formatPickupTime(order.delivery_requested_at)}</strong>
        </div>
      )}
      {order.fulfillment_type === "delivery" && order.fulfillment_status === "NEW" &&
        (order.delivery_time_mode !== "SCHEDULED" || order.estimated_ready_at) && (
        <div className="notice delivery-order-timing">
          {order.estimated_ready_at ? (
            <>
              <strong>{locale === "en" ? "The kitchen expects the order to be ready around " : locale === "sr" ? "Kuhinja očekuje da će porudžbina biti spremna oko " : "Кухня планирует закончить примерно к "}{formatPickupTime(order.estimated_ready_at)}</strong>
              <small>{locale === "en" ? "The time is approximate and may change." : locale === "sr" ? "Vreme je okvirno i može se promeniti." : "Время примерное и может измениться."}</small>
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
      {order.fulfillment_status === "NEW" && order.menu_location_code !== "telep" && (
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
      <Totals delivery={order.fulfillment_type==="delivery"} subtotal={order.subtotal_minor} total={order.total_minor} locale={locale} />
      <div className="panel-list">
        <div className="split"><span>{copy.receiving}</span><strong>{fulfillmentText(order, locale)}</strong></div>
        {isTerminalOrderStatus(order.fulfillment_status) && order.fulfillment_type === "pickup" && <div className="split"><span>{copy.pickupAt}</span><strong>{formatPickupTime(order.pickup_at)}</strong></div>}
        {isTerminalOrderStatus(order.fulfillment_status) && order.fulfillment_type === "pickup" && order.pickup_address && <div className="split"><span>{copy.address}</span><strong>{order.pickup_address}</strong></div>}
        <div className="split"><span>{copy.payment}</span><strong>{paymentStatusLabel(order, locale)}</strong></div>
      </div>
      <button className="secondary full" onClick={() => navigate({ name: "support" })}>{t(locale, "support")}</button>
      {order.menu_location_code!=="telep" && isTerminalOrderStatus(order.fulfillment_status) && <button className="primary full" onClick={()=>onRepeat(order)}>{locale==="ru"?"Повторить заказ":locale==="sr"?"Ponovi porudžbinu":"Order again"}</button>}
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
  if (!orders.length) return <EmptyState title={copy.historyEmpty} locale={locale} />;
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
	reservation,
	locations,
	locationCode,
	availability,
	guests,
	day,
	selected,
	loading,
	submitting,
	onGuests,
	onDay,
	onSelect,
	onSubmit,
	onCancel,
}: {
	locale: Locale;
	reservation: Reservation | null;
	locations: ReservationLocation[];
	locationCode: string;
	availability: ReservationAvailability | null;
	guests: number;
	day: string;
	selected: { date: string; minute: number } | null;
	loading: boolean;
	submitting: boolean;
	onGuests(guests: number): void;
	onDay(day: string): void;
	onSelect(date: string, minute: number): void;
	onSubmit(): void;
	onCancel(): void;
}) {
	const copy = bookingCopy(locale);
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
	const refreshing = loading || availability?.guests !== guests;
	const location = locations.find((item) => item.code === locationCode);
	const availableDays = bookingDays(availability?.days || [], day);
	const activeDay = availableDays.find(item => item.date === day);
	return (
		<div className="page narrow booking-page">
			<div className="page-title booking-title"><h1>{copy.title}</h1><p>{location?.address}</p></div>
			{location && !location.is_open && <div className="booking-empty">{copy.closed}</div>}
			{location?.is_open && <>
			<section className="booking-guests" aria-label={copy.guestLabel}>
				<span className="booking-guest-label">{copy.guestLabel}</span>
					<select className="booking-guest-select" aria-label={copy.guestLabel} value={guests} disabled={submitting} onChange={(event) => onGuests(Number(event.target.value))}>
						{Array.from({ length: location.max_guests }, (_, index) => index + 1).map((count) => <option key={count} value={count}>{copy.guests(count)}</option>)}
					</select>
			</section>
			{activeDay && (
				<section className="booking-days">
					<div className="booking-date-list" aria-label={copy.chooseDate}>
						{availableDays.map((item) => (
							<button type="button" className={activeDay.date === item.date ? "active" : ""} aria-pressed={activeDay.date === item.date} key={item.date} disabled={submitting} onClick={() => onDay(item.date)}>{formatBookingDateCompact(item.date, locale)}</button>
						))}
					</div>
					{refreshing || !activeDay.minutes.length ? (
						<div className="booking-empty" role="status">{refreshing ? copy.loading : copy.noSlots}</div>
					) : <>
						<strong className="booking-time-label">{copy.chooseTime}</strong>
						<div className="booking-hours">
							{activeDay.minutes.map((minute) => {
								const active = selected?.date === activeDay.date && selected.minute === minute;
								return <button type="button" className={active ? "active" : ""} key={minute} disabled={submitting} onClick={() => onSelect(activeDay.date, minute)}>{formatBookingTime(minute)}</button>;
							})}
						</div>
					</>}
				</section>
			)}
			{!loading && !activeDay && <div className="booking-empty">{copy.empty}</div>}
			{selected && selected.date === day && !refreshing && (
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
		title: "Rezervacija stola", loading: "Učitavanje...", booked: "Rezervacija je potvrđena",
		locationLabel: "Lokacija", closed: "Rezervacije su trenutno zatvorene",
		guestLabel: "Broj gostiju", guestsLabel: "Gosti", timeLabel: "Vreme", chooseDate: "Izaberite datum", chooseTime: "Slobodno vreme", guests: (count: number) => `${count} ${count % 100 >= 11 && count % 100 <= 14 ? "gostiju" : count % 10 === 1 ? "gost" : count % 10 >= 2 && count % 10 <= 4 ? "gosta" : "gostiju"}`, noSlots: "Nema mesta za ovaj datum. Izaberite drugi dan ili promenite broj gostiju.", empty: "Trenutno nema slobodnih termina.",
		submit: "REZERVIŠI", booking: "REZERVIŠEMO...", cancel: "OTKAŽI REZERVACIJU", cancelling: "OTKAZUJEMO...",
		cancelTitle: "Otkazati rezervaciju?", cancelMessage: "Termin će odmah biti oslobođen.", cancelConfirm: "Otkaži",
	};
	if (locale === "en") return {
		title: "Table booking", loading: "Loading...", booked: "Booking confirmed",
		locationLabel: "Location", closed: "Bookings are currently closed",
		guestLabel: "Number of guests", guestsLabel: "Guests", timeLabel: "Time", chooseDate: "Choose a date", chooseTime: "Available times", guests: (count: number) => `${count} ${count === 1 ? "guest" : "guests"}`, noSlots: "No tables available for this date. Choose another day or change the party size.", empty: "There are currently no available times.",
		submit: "BOOK TABLE", booking: "BOOKING...", cancel: "CANCEL BOOKING", cancelling: "CANCELLING...",
		cancelTitle: "Cancel the booking?", cancelMessage: "The time will become available immediately.", cancelConfirm: "Cancel",
	};
	return {
		title: "Бронь стола", loading: "Загрузка...", booked: "Бронь подтверждена",
		locationLabel: "Точка", closed: "Бронирование временно закрыто",
		guestLabel: "Количество гостей", guestsLabel: "Гости", timeLabel: "Время", chooseDate: "Выберите дату", chooseTime: "Свободное время", guests: (count: number) => `${count} ${count % 100 >= 11 && count % 100 <= 14 ? "гостей" : count % 10 === 1 ? "гость" : count % 10 >= 2 && count % 10 <= 4 ? "гостя" : "гостей"}`, noSlots: "На эту дату мест нет. Выберите другой день или измените число гостей.", empty: "Сейчас свободного времени нет.",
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

function Qty({ value, min = 0, locale, onMinus, onPlus }: { value: number; min?: number; locale: Locale; onMinus: () => void; onPlus: () => void }) {
  const copy = clientCopy(locale);
  return (
    <div className="qty">
      <button disabled={value <= min} onClick={onMinus} aria-label={copy.minus}><Icon name="minus" size={16} /></button>
      <span>{value}</span>
      <button disabled={value >= 99} onClick={onPlus} aria-label={copy.plus}><Icon name="plus" size={16} /></button>
    </div>
  );
}

function Totals({ subtotal, total, locale, delivery }: { delivery?: boolean; subtotal: number; total: number; locale: Locale }) {
  if (!delivery && subtotal === total) {
    return (
      <div className="totals single-total">
        <div><span>{t(locale, "total")}</span><strong>{money(total)}</strong></div>
      </div>
    );
  }
  return (
    <div className="totals">
      <div><span>{t(locale, "subtotal")}</span><strong>{money(subtotal)}</strong></div>
      {delivery && <div><span>{clientCopy(locale).delivery}</span><strong>{total>subtotal ? money(total-subtotal) : services(locale).free}</strong></div>}
      <div><span>{t(locale, "total")}</span><strong>{money(total)}</strong></div>
    </div>
  );
}

type CheckoutMethod = Extract<PaymentMethod, "cash" | "terminal" | "crypto">;

function checkoutPaymentMethods(methods: PaymentMethod[]): Array<CheckoutMethod> {
  const supported = methods.filter((method): method is CheckoutMethod => method === "cash" || method === "terminal" || method === "crypto");
  return supported;
}

function paymentMethodTitle(method: CheckoutMethod, locale: Locale): string {
  if (method === "terminal") return locale === "ru" ? "Картой при получении" : locale === "sr" ? "Karticom pri preuzimanju" : "Card on receipt";
  if (method === "crypto") return "Crypto TEST";
  return checkoutCopy(locale).cashTitle;
}

function paymentStatusLabel(order: Order, locale: Locale): string {
  const copy = clientCopy(locale);
  if (order.payment_method === "crypto") return order.payment_status === "PAID" ? "Crypto TEST · PAID" : "Crypto TEST";
  if (order.payment_method === "terminal") return order.payment_status === "PAID" ? copy.card + " · " + copy.paid : paymentMethodTitle("terminal", locale);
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

function splitRecommendationDescription(description: string) {
  return { description: (description || "").replace(/^(?:Рекомендация от разработчика|Preporuka developera|Chef's recommendation):\s*/i, "").trim() };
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
  if (locale === "ru") return "Сегодня в Подбаре выходной";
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
  const comparable = ({ server_time, ...values }: Runtime) => JSON.stringify(values);
  return comparable(current) === comparable(incoming);
}

function errorText(err: unknown, locale: Locale = "ru"): string {
  const code = typeof err === "object" && err && "code" in err ? String((err as { code: unknown }).code) : String((err as Error)?.message || err);
  const details = typeof err === "object" && err && "details" in err ? (err as { details?: Record<string, unknown> }).details : undefined;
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
      TERMINAL_UNAVAILABLE: "Терминал недоступен. Проверьте способ оплаты и подтвердите заказ ещё раз.",
      CASH_LOCATION_REQUIRED: "Подтвердите местоположение",
      CASH_LOCATION_OUTSIDE: "Вы слишком далеко от Нови Сада для заказа",
      CASH_LOCATION_INACCURATE: "Геолокация неточная. Повторите проверку у окна или на улице.",
      PICKUP_UNAVAILABLE: "Самовывоз сейчас недоступен",
      PICKUP_SLOT_UNAVAILABLE: "Это время уже недоступно. Выберите другой слот.",
		DELIVERY_UNAVAILABLE: "Доставка временно недоступна. Можно оформить самовывоз.",
		DELIVERY_TIMING_UNAVAILABLE: "На сегодня свободного времени уже нет.",
		DELIVERY_SLOT_UNAVAILABLE: "На это время уже набралась очередь. Выберите ближайший свободный вариант.",
		DELIVERY_TIME_INVALID: "Выберите доступное время из списка.",
			RESERVATION_UNAVAILABLE: "Это время только что заняли. Выберите другое.",
			RESERVATION_LOCATION_CLOSED: "Бронирование временно закрыто.",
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
      TERMINAL_UNAVAILABLE: "Terminal nije dostupan. Proverite način plaćanja i potvrdite porudžbinu.",
      CASH_LOCATION_REQUIRED: "Potvrdite lokaciju",
      CASH_LOCATION_OUTSIDE: "Predaleko ste od Novog Sada za porudžbinu",
      CASH_LOCATION_INACCURATE: "Geolokacija nije dovoljno precizna. Ponovite proveru pored prozora ili napolju.",
      PICKUP_UNAVAILABLE: "Lično preuzimanje trenutno nije dostupno",
      PICKUP_SLOT_UNAVAILABLE: "Ovaj termin više nije dostupan. Izaberite drugi.",
		DELIVERY_UNAVAILABLE: "Dostava je trenutno nedostupna. Možete izabrati lično preuzimanje.",
		DELIVERY_TIMING_UNAVAILABLE: "Danas više nema slobodnih termina.",
		DELIVERY_SLOT_UNAVAILABLE: "Ovaj termin je popunjen. Izaberite sledeći slobodan.",
		DELIVERY_TIME_INVALID: "Izaberite dostupno vreme sa liste.",
			RESERVATION_UNAVAILABLE: "Ovaj termin je upravo rezervisan. Izaberite drugi.",
			RESERVATION_LOCATION_CLOSED: "Rezervacije su trenutno zatvorene.",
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
      TERMINAL_UNAVAILABLE: "Card terminal unavailable. Check the payment method and confirm again.",
      CASH_LOCATION_REQUIRED: "Confirm your location",
      CASH_LOCATION_OUTSIDE: "You are too far from Novi Sad to place an order",
      CASH_LOCATION_INACCURATE: "Geolocation is not accurate enough. Repeat the check near a window or outside.",
      PICKUP_UNAVAILABLE: "Pickup is currently unavailable",
      PICKUP_SLOT_UNAVAILABLE: "This pickup time is no longer available. Choose another slot.",
		DELIVERY_UNAVAILABLE: "Delivery is temporarily unavailable. You can choose pickup.",
		DELIVERY_TIMING_UNAVAILABLE: "There are no delivery preparation slots left today.",
		DELIVERY_SLOT_UNAVAILABLE: "That time just filled up. Choose the nearest available slot.",
		DELIVERY_TIME_INVALID: "Choose an available time from the list.",
			RESERVATION_UNAVAILABLE: "This time was just booked. Choose another one.",
			RESERVATION_LOCATION_CLOSED: "Bookings are currently closed.",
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
