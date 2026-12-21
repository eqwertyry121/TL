import type { Category, MenuLocationCode } from "@tk-delivery/api-client/generated";
import type { Calculation, CartLine, CartState, CashLocationChallenge, CheckoutDraft, Locale } from "./types";

const CART_KEY = "tk-client-cart-v1";
const CHECKOUT_KEY = "tk-client-checkout-v1";
const CHECKOUT_PROGRESS_KEY = "tk-client-checkout-progress-v1";
const LOCALE_KEY = "tk-client-locale";
const IDEMPOTENCY_KEY = "tk-client-pending-intent";
const ADDITION_IDEMPOTENCY_KEY_PREFIX = "tk-client-pending-addition.";
const PUBLIC_DATA_KEY_PREFIX = "tk.menu.v2.";
const LEGACY_PUBLIC_DATA_KEY = "tk-client-public-menu-v2";
const CHECKOUT_DRAFT_TTL_MS = 12 * 60 * 60 * 1000;
const PUBLIC_DATA_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CheckoutProgress {
  version: 1;
  cartSignature: string;
  calculation: Calculation;
  cashLocation: CashLocationChallenge | null;
  savedAt: string;
}

export interface CachedPublicData {
  version: 2;
  locale: Locale;
  menu_revision: number;
  categories: Category[];
  savedAt: string;
}

// Older server responses and caches may contain null for an empty category.
export function normalizeMenuCategories(categories: Category[]): Category[] {
  return categories.map((category) => Array.isArray(category.items) ? category : { ...category, items: [] });
}

interface StoredCheckoutDraft {
  version: 1;
  draft: Partial<CheckoutDraft> & { details?: string; floor?: string; apartment?: string; phone?: string };
  savedAt: string;
}

let legacySensitiveLocalStorageCleared = false;

function clearLegacySensitiveLocalStorage(): void {
  if (legacySensitiveLocalStorageCleared) return;
  legacySensitiveLocalStorageCleared = true;
  removeLocalStorageItem(CHECKOUT_KEY);
  removeLocalStorageItem(CHECKOUT_PROGRESS_KEY);
  removeLocalStorageItem(IDEMPOTENCY_KEY);
}

function removeLocalStorageItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore storage access errors
  }
}

function removeSessionStorageItem(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore storage access errors
  }
}

const emptyCheckoutDraft = (): CheckoutDraft => ({
  street: "",
  houseNumber: "",
  entrance: "",
  comment: "",
  fulfillmentType: "delivery",
  pickupLocationCode: "",
  pickupAt: "",
  deliveryTimeMode: "ASAP",
  deliveryRequestedAt: "",
});

function locationStorageKey(key: string, location: MenuLocationCode): string {
  return location === "telep" ? key : `${key}.${location}`;
}

export function loadCart(location: MenuLocationCode = "podbara"): CartState {
  try {
    const parsed = JSON.parse(localStorage.getItem(locationStorageKey(CART_KEY, location)) || "");
    if (parsed?.version === 1 && parsed.lines && typeof parsed.lines === "object") {
      return parsed;
    }
  } catch {
    // ignore corrupted local state
  }
  return { version: 1, lines: {} };
}

export function saveCart(cart: CartState, location: MenuLocationCode = "podbara"): void {
  try {
    localStorage.setItem(locationStorageKey(CART_KEY, location), JSON.stringify(cart));
  } catch {
    // Cart persistence is best-effort; current in-memory state stays usable.
  }
}

export function clearCart(location: MenuLocationCode = "podbara"): void {
  removeLocalStorageItem(locationStorageKey(CART_KEY, location));
}

export function upsertCartLine(cart: CartState, line: CartLine): CartState {
  const next = { ...cart.lines };
  if (line.quantity <= 0) {
    delete next[line.itemId];
  } else {
    next[line.itemId] = line;
  }
  return { version: 1, lines: next };
}

function checkoutKey(key: string, menu?: MenuLocationCode) {
  return menu ? key + "." + menu : key;
}

export function loadCheckoutDraft(menu?: MenuLocationCode): CheckoutDraft {
  clearLegacySensitiveLocalStorage();
  try {
    const parsed = JSON.parse(sessionStorage.getItem(checkoutKey(CHECKOUT_KEY, menu)) || "") as StoredCheckoutDraft;
    if (parsed?.version === 1 && parsed.draft && isRecent(parsed.savedAt, CHECKOUT_DRAFT_TTL_MS)) {
      return normalizeCheckoutDraft(parsed.draft);
    }
    removeSessionStorageItem(checkoutKey(CHECKOUT_KEY, menu));
  } catch {
    removeSessionStorageItem(checkoutKey(CHECKOUT_KEY, menu));
  }
  return emptyCheckoutDraft();
}

export function saveCheckoutDraft(draft: CheckoutDraft, menu?: MenuLocationCode): void {
  try {
    sessionStorage.setItem(checkoutKey(CHECKOUT_KEY, menu), JSON.stringify({
      version: 1,
      draft,
      savedAt: new Date().toISOString(),
    } satisfies StoredCheckoutDraft));
  } catch {
    // Checkout draft persistence is best-effort and must not break ordering.
  }
}

function normalizeCheckoutDraft(draft: Partial<CheckoutDraft> & { details?: string; floor?: string; apartment?: string; phone?: string }): CheckoutDraft {
  const draftWithoutPhone = { ...draft };
  delete draftWithoutPhone.phone;
  const next = { ...emptyCheckoutDraft(), ...draftWithoutPhone };
  if (!next.houseNumber && next.street) {
    const match = next.street.trim().match(/^(.+?)\s+([0-9][0-9A-Za-zА-Яа-я./-]*)$/u);
    if (match) {
      next.street = match[1].trim();
      next.houseNumber = match[2].trim();
    }
  }

  if (draft.details && !next.entrance) {
    const parts = draft.details
      .split(/[,;]+/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length >= 1) next.entrance = parts[0];
  }

  return next;
}

export function checkoutCartSignature(lines: CartLine[]): string {
  return lines
    .map((line) => `${line.itemId}:${line.quantity}:${line.unitPriceMinor}:${line.menuVersion}`)
    .sort()
    .join("|");
}

export function loadCheckoutProgress(cartSignature: string, menu?: MenuLocationCode): CheckoutProgress | null {
  clearLegacySensitiveLocalStorage();
  if (!cartSignature) return null;
  try {
    const parsed = JSON.parse(sessionStorage.getItem(checkoutKey(CHECKOUT_PROGRESS_KEY, menu)) || "") as CheckoutProgress;
    if (parsed?.version !== 1 || parsed.cartSignature !== cartSignature || !isFuture(parsed.calculation?.expires_at)) {
      clearCheckoutProgress(menu);
      return null;
    }
    if (parsed.cashLocation && !isFuture(parsed.cashLocation.expires_at)) {
      return { ...parsed, cashLocation: null };
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveCheckoutProgress(cartSignature: string, calculation: Calculation | null, cashLocation: CashLocationChallenge | null, menu?: MenuLocationCode): void {
  if (!cartSignature || !calculation || !isFuture(calculation.expires_at)) {
    clearCheckoutProgress(menu);
    return;
  }
  const progress: CheckoutProgress = {
    version: 1,
    cartSignature,
    calculation,
    cashLocation: cashLocation && isFuture(cashLocation.expires_at) ? cashLocation : null,
    savedAt: new Date().toISOString(),
  };
  try {
    sessionStorage.setItem(checkoutKey(CHECKOUT_PROGRESS_KEY, menu), JSON.stringify(progress));
  } catch {
    // Progress cache is an accelerator only.
  }
}

export function clearCheckoutProgress(menu?: MenuLocationCode): void {
  removeSessionStorageItem(checkoutKey(CHECKOUT_PROGRESS_KEY, menu));
}

export function loadLocale(fallback: Locale): Locale {
  try {
    const stored = localStorage.getItem(LOCALE_KEY);
    return stored === "sr" || stored === "en" || stored === "ru" ? stored : fallback;
  } catch {
    return fallback;
  }
}

export function saveLocale(locale: Locale): void {
  try {
    localStorage.setItem(LOCALE_KEY, locale);
  } catch {
    // Locale can fall back to Telegram/browser language on next load.
  }
}

export function loadCachedPublicData(locale: Locale, location: MenuLocationCode = "podbara"): CachedPublicData | null {
  const key = locationStorageKey(publicDataKey(locale), location);
  try {
    removeLocalStorageItem(LEGACY_PUBLIC_DATA_KEY);
    const parsed = JSON.parse(localStorage.getItem(key) || "") as CachedPublicData;
    if (
      parsed?.version === 2 &&
      parsed.locale === locale &&
      typeof parsed.menu_revision === "number" &&
      Array.isArray(parsed.categories) &&
      isRecent(parsed.savedAt, PUBLIC_DATA_TTL_MS)
    ) {
      return { ...parsed, categories: normalizeMenuCategories(parsed.categories) };
    }
    removeLocalStorageItem(key);
  } catch {
    // Public cache is only a startup accelerator.
    removeLocalStorageItem(key);
  }
  return null;
}

export function saveCachedPublicData(locale: Locale, menuRevision: number, categories: Category[], location: MenuLocationCode = "podbara"): void {
  try {
    removeLocalStorageItem(LEGACY_PUBLIC_DATA_KEY);
    localStorage.setItem(locationStorageKey(publicDataKey(locale), location), JSON.stringify({
      version: 2,
      locale,
      menu_revision: menuRevision,
      categories,
      savedAt: new Date().toISOString(),
    } satisfies CachedPublicData));
  } catch {
    // Public cache is best-effort and never required for checkout correctness.
  }
}

function publicDataKey(locale: Locale): string {
  return `${PUBLIC_DATA_KEY_PREFIX}${locale}`;
}

export function pendingIdempotencyKey(location: MenuLocationCode = "podbara"): string {
  clearLegacySensitiveLocalStorage();
  const storageKey = locationStorageKey(IDEMPOTENCY_KEY, location);
  try {
    let key = sessionStorage.getItem(storageKey);
    if (!key) {
      key = crypto.randomUUID();
      sessionStorage.setItem(storageKey, key);
    }
    return key;
  } catch {
    return crypto.randomUUID();
  }
}

export function resetPendingIdempotencyKey(location: MenuLocationCode = "podbara"): void {
  removeSessionStorageItem(locationStorageKey(IDEMPOTENCY_KEY, location));
}

export function pendingAdditionIdempotencyKey(orderId: string, signature: string): string {
  clearLegacySensitiveLocalStorage();
  const key = `${ADDITION_IDEMPOTENCY_KEY_PREFIX}${orderId}.${signature}`;
  try {
    let value = sessionStorage.getItem(key);
    if (!value) {
      value = crypto.randomUUID();
      sessionStorage.setItem(key, value);
    }
    return value;
  } catch {
    return crypto.randomUUID();
  }
}

export function resetPendingAdditionIdempotencyKey(orderId: string): void {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(`${ADDITION_IDEMPOTENCY_KEY_PREFIX}${orderId}.`)) {
        removeSessionStorageItem(key);
      }
    }
  } catch {
    // ignore storage access errors
  }
}

function isFuture(value: string | undefined): boolean {
  if (!value) return false;
  const expiresAt = new Date(value).getTime();
  return Number.isFinite(expiresAt) && expiresAt > Date.now() + 3000;
}

function isRecent(value: string | undefined, ttlMs: number): boolean {
  if (!value) return false;
  const savedAt = new Date(value).getTime();
  return Number.isFinite(savedAt) && Date.now() - savedAt <= ttlMs;
}

export function repeatCart(items: import("@tk-delivery/api-client/generated").OrderItem[], categories: import("@tk-delivery/api-client/generated").Category[]) {
  const menu = new Map(categories.flatMap(group => group.items.map(item => [item.id, item] as const)));
  const cart: CartState = { version: 1, lines: {} };
  let changed = false;
  for (const line of items) {
    const id = line.menu_item_id;
    const item = menu.get(id);
    const quantity = (cart.lines[id]?.quantity || 0) + line.quantity;
    cart.lines[id] = {
      itemId: id, title: item?.title || line.snapshot_title, quantity,
      unitPriceMinor: item?.price_minor ?? line.unit_price_minor,
      menuVersion: item?.version || 0, updatedAt: new Date().toISOString(),
    };
    changed ||= !item || item.price_minor !== line.unit_price_minor;
  }
  for (const line of Object.values(cart.lines)) {
    const quantity = Math.min(99, Math.max(line.quantity, menu.get(line.itemId)?.min_quantity || 1));
    changed ||= quantity !== line.quantity;
    line.quantity = quantity;
  }
  return { cart, changed };
}
