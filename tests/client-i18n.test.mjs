import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { bookingDate, bookingDays } from "../apps/client/src/booking.ts";
import { t } from "../apps/client/src/i18n.ts";
import { routeFromStartParam, routeService, routeToHash } from "../apps/client/src/route.ts";
import { clientCopy, localizedWeightText } from "../apps/client/src/client-copy.ts";

test("client copy covers the primary customer flow in every locale", () => {
  const expected = {
    ru: ["В корзину", "Корзина пуста", "Дозаказ", "Показать ещё"],
    sr: ["U korpu", "Korpa je prazna", "Dodatna porudžbina", "Prikaži još"],
    en: ["Add to cart", "Cart is empty", "Add to order", "Show more"],
  };

  for (const [locale, values] of Object.entries(expected)) {
    const copy = clientCopy(locale);
    assert.deepEqual(
      [copy.addToCart, copy.emptyCart, copy.addition, copy.showMore],
      values,
      `${locale} must have customer-facing copy`,
    );
  }
});

test("the three service tabs and delivery fee are localized", async () => {
  const screen = await readFile(new URL("../apps/client/src/ServiceChoice.tsx", import.meta.url), "utf8");
  for (const [locale, delivery, pickup, booking, progress] of [
    ["ru", "Доставка", "Самовывоз", "Бронь стола", "До бесплатной доставки"],
    ["sr", "Dostava", "Preuzimanje", "Rezervacija", "Do besplatne dostave"],
    ["en", "Delivery", "Pickup", "Book a table", "To free delivery"],
  ]) {
    const copy = clientCopy(locale);
    assert.deepEqual([copy.delivery, copy.pickup, t(locale, "booking")], [delivery, pickup, booking]);
    assert.ok(screen.includes(progress), progress);
  }
  const [tabs, home] = screen.split("export function ServiceChoice(");
  assert.doesNotMatch(tabs, /<img|feast|family-box|Самовывоз \/ бронь стола/);
  assert.match(home, /className="feast" aria-hidden="true"/);
  assert.ok(screen.includes("Доставка бесплатная от"));
  assert.match(tabs, /const restaurantAddress = "Temerinska 44"/);
  for (const key of ["pickup", "booking"]) {
    assert.ok(tabs.split("\n").some(line => line.includes(`["${key}",`) && line.includes("restaurantAddress")));
  }
});

test("service links open the right menu and preserve context on detail screens", () => {
  const menu = { name: "menu" };
  assert.equal(routeService(menu, "#/"), null);
  assert.equal(routeService(menu, "#/delivery"), "delivery");
  assert.equal(routeService(menu, "#/pickup?from=home"), "podbara");
  assert.equal(routeService({ name: "booking" }, "#/booking"), "podbara");
  assert.equal(routeService(routeFromStartParam(menu, "booking"), "#/"), "podbara");
  for (const name of ["menu", "dish", "cart", "checkout", "orders", "order", "add"]) {
    const route = { name, id: "1" };
    assert.equal(routeService(route, routeToHash(route)), undefined);
  }
});

test("shared menu portion labels follow the selected locale", () => {
  assert.equal(localizedWeightText("на 4–5 человек", "sr"), "za 4–5 osoba");
  assert.equal(localizedWeightText("на 4–5 человек", "en"), "serves 4–5");
  assert.equal(localizedWeightText("1 шт.", "sr"), "1 kom.");
  assert.equal(localizedWeightText("300 гр", "en"), "300 g");
  assert.equal(localizedWeightText("0.5 л", "en"), "0.5 l");
});

test("customer screens do not render known Russian-only controls directly", async () => {
  const source = await readFile(new URL("../apps/client/src/App.tsx", import.meta.url), "utf8");
  const forbidden = [
    />\s*В корзину/,
    />\s*Добавить к заказу/,
    />\s*Показать ещё/,
    />\s*Блюдо недоступно/,
    /aria-label="Назад"/,
    /aria-label="Минус"/,
    /aria-label="Плюс"/,
  ];

  for (const pattern of forbidden) assert.doesNotMatch(source, pattern);

  const directCyrillicJsx = [...source.matchAll(/>\s*([^<{\n]*[А-Яа-яЁё][^<{\n]*)\s*</g)].map((match) => match[1].trim());
  assert.deepEqual(directCyrillicJsx, [], `direct Russian JSX bypasses locale copy: ${directCyrillicJsx.join(" | ")}`);
});

test("changing guest count or refreshing availability never silently moves a booking", () => {
  const sunday = { date: "2026-12-20", minutes: [720], hours: [12] };
  const monday = { date: "2026-12-21", minutes: [735], hours: [] };
  assert.equal(bookingDate("", [sunday, monday]), sunday.date);
  for (const days of [[sunday, monday], [sunday, { ...monday, minutes: [] }], [sunday], []]) {
    const selected = bookingDate(monday.date, days);
    assert.equal(selected, monday.date);
    const shown = bookingDays(days, selected);
    assert.deepEqual(shown.map(day => day.date), days.length ? [sunday.date, monday.date] : [monday.date]);
    assert.deepEqual(shown.find(d => d.date === selected)?.minutes, days.includes(monday) ? [735] : []);
    assert.equal(shown.some(d => d.date === sunday.date), days.includes(sunday));
  }
});
