import assert from "node:assert/strict";
import test from "node:test";

import {
  clearCart,
  repeatCart,
  loadCachedPublicData,
  loadCart,
  loadCheckoutDraft,
  loadLocale,
  normalizeMenuCategories,
  pendingIdempotencyKey,
  saveCachedPublicData,
  saveCart,
  saveCheckoutDraft,
  saveCheckoutProgress,
  saveLocale,
} from "../apps/client/src/storage.ts";

test("empty menu categories from API and cached data remain usable", () => {
  const env = installLocalStorage();
  try {
    const categories = [{ id: "empty", title: "Empty", sort_order: 1, items: null }, { id: "full", title: "Full", sort_order: 2, items: [{ id: "dish" }] }];
    assert.deepEqual(normalizeMenuCategories(categories)[0].items, []);
    assert.equal(normalizeMenuCategories(categories)[1].items[0].id, "dish");
    localStorage.setItem("tk.menu.v2.ru.podbara", JSON.stringify({ version: 2, locale: "ru", menu_revision: 1, categories, savedAt: new Date().toISOString() }));
    const cached = loadCachedPublicData("ru");
    assert.deepEqual(cached?.categories[0].items, []);
    assert.equal(cached?.categories[1].items[0].id, "dish");
  } finally { env.restore(); }
});

test("public menu cache is isolated per locale and clears the legacy shared key", () => {
  const env = installLocalStorage();
  try {
    localStorage.setItem("tk-client-public-menu-v2", JSON.stringify({ version: 2 }));
    saveCachedPublicData("ru", 11, [{ id: "ru-menu" }]);
    saveCachedPublicData("sr", 22, [{ id: "sr-menu" }]);

    assert.equal(localStorage.getItem("tk-client-public-menu-v2"), null);
    assert.equal(loadCachedPublicData("ru")?.menu_revision, 11);
    assert.equal(loadCachedPublicData("ru")?.categories[0]?.id, "ru-menu");
    assert.equal(loadCachedPublicData("sr")?.menu_revision, 22);
    assert.equal(loadCachedPublicData("sr")?.categories[0]?.id, "sr-menu");
  } finally {
    env.restore();
  }
});

test("default Podbara never reuses the retired cart or menu", () => {
  const env = installLocalStorage();
  try {
    saveCart({ version: 1, lines: { telepDish: { itemId: "telepDish" } } }, "telep");
    saveCart({ version: 1, lines: { podbaraDish: { itemId: "podbaraDish" } } }, "podbara");
    saveCachedPublicData("ru", 11, [{ id: "telep-menu" }], "telep");
    saveCachedPublicData("ru", 11, [{ id: "podbara-menu" }], "podbara");
    assert.deepEqual(Object.keys(loadCart().lines), ["podbaraDish"]);
    assert.equal(loadCachedPublicData("ru", "podbara")?.categories[0].id, "podbara-menu");
    clearCart("podbara");
    assert.deepEqual(loadCart("podbara").lines, {});
    assert.deepEqual(Object.keys(loadCart("telep").lines), ["telepDish"]);
    assert.equal(loadCachedPublicData("ru", "telep")?.categories[0].id, "telep-menu");
  } finally { env.restore(); }
});

test("delivery and restaurant have separate menus, carts and session drafts", () => {
  const env = installLocalStorage();
  try {
    for (const service of ["delivery","podbara"]) {
      saveCart({version:1,lines:{ [service]: {itemId: service} }},service);
      saveCheckoutDraft({...loadCheckoutDraft(service), comment:service},service);
      saveCachedPublicData("ru",15,[{id:service}],service);
    }
    for (const service of ["delivery","podbara"]) {
      assert.equal(loadCheckoutDraft(service).comment, service);
      assert.equal(loadCachedPublicData("ru",service).categories[0].id,service);
      assert.deepEqual(Object.keys(loadCart(service).lines),[service]);
    }
    clearCart("delivery");
    assert.deepEqual(loadCart("delivery").lines,{});
    assert.ok(loadCart("podbara").lines.podbara);
  } finally { env.restore(); }
});

test("public menu cache safely removes corrupt, old-schema and expired entries", () => {
  const env = installLocalStorage();
  try {
    localStorage.setItem("tk.menu.v2.ru.podbara", "{not json");
    assert.equal(loadCachedPublicData("ru"), null);
    assert.equal(localStorage.getItem("tk.menu.v2.ru.podbara"), null);

    localStorage.setItem("tk.menu.v2.ru.podbara", JSON.stringify({
      version: 1,
      locale: "ru",
      menu_revision: 1,
      categories: [],
      savedAt: new Date().toISOString(),
    }));
    assert.equal(loadCachedPublicData("ru"), null);
    assert.equal(localStorage.getItem("tk.menu.v2.ru.podbara"), null);

    localStorage.setItem("tk.menu.v2.ru.podbara", JSON.stringify({
      version: 2,
      locale: "ru",
      menu_revision: 1,
      categories: [],
      savedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    }));
    assert.equal(loadCachedPublicData("ru"), null);
    assert.equal(localStorage.getItem("tk.menu.v2.ru.podbara"), null);
  } finally {
    env.restore();
  }
});

test("client storage helpers survive unavailable browser storage", () => {
  const env = installThrowingStorage();
  try {
    assert.deepEqual(loadCart(), { version: 1, lines: {} });
    assert.doesNotThrow(() => saveCart({ version: 1, lines: {} }));
    assert.doesNotThrow(() => clearCart());
    assert.deepEqual(loadCheckoutDraft(), {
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
    assert.doesNotThrow(() => saveCheckoutDraft({
      street: "",
      houseNumber: "",
      entrance: "",
      comment: "",
      fulfillmentType: "delivery",
      pickupAt: "",
      deliveryTimeMode: "ASAP",
      deliveryRequestedAt: "",
    }));
    assert.doesNotThrow(() => saveCheckoutProgress("", null, null));
    assert.equal(loadLocale("ru"), "ru");
    assert.doesNotThrow(() => saveLocale("sr"));
    assert.equal(loadCachedPublicData("ru"), null);
    assert.match(pendingIdempotencyKey(), /^[0-9a-f-]{36}$/i);
  } finally {
    env.restore();
  }
});

function installLocalStorage() {
  const previous = globalThis.localStorage;
  const session = globalThis.sessionStorage;
  const makeStorage = () => {
    const values = new Map();
    return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
    removeItem(key) {
      values.delete(key);
    },
    clear() {
      values.clear();
    },
    };
  };
  globalThis.localStorage = makeStorage();
  globalThis.sessionStorage = makeStorage();
  return {
    restore() {
      if (session === undefined) delete globalThis.sessionStorage;
      else globalThis.sessionStorage = session;
      if (previous === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = previous;
      }
    },
  };
}

function installThrowingStorage() {
  const previousLocal = globalThis.localStorage;
  const previousSession = globalThis.sessionStorage;
  const throwingStorage = {
    getItem() {
      throw new Error("storage unavailable");
    },
    setItem() {
      throw new Error("storage unavailable");
    },
    removeItem() {
      throw new Error("storage unavailable");
    },
    key() {
      throw new Error("storage unavailable");
    },
    get length() {
      throw new Error("storage unavailable");
    },
  };
  globalThis.localStorage = throwingStorage;
  globalThis.sessionStorage = throwingStorage;
  return {
    restore() {
      if (previousLocal === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = previousLocal;
      }
      if (previousSession === undefined) {
        delete globalThis.sessionStorage;
      } else {
        globalThis.sessionStorage = previousSession;
      }
    },
  };
}

test("repeat uses today's price, current minimum and flags missing dishes", () => {
  const item = { menu_item_id: "a", snapshot_title: "A", unit_price_minor: 100, quantity: 1 };
  const result = repeatCart([item, item, { ...item, menu_item_id: "b", snapshot_title: "B" }], [
    { items: [{ id: "a", title: "A2", price_minor: 200, version: 3, min_quantity: 5 }] },
  ]);
  assert.equal(result.changed, true);
  assert.equal(result.cart.lines.a.quantity, 5);
  assert.equal(result.cart.lines.a.unitPriceMinor, 200);
  assert.equal(result.cart.lines.b.menuVersion, 0);
  assert.equal(result.cart.lines.b.title, "B");
});
