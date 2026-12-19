import { useEffect, useState } from "react";
import type { ActiveLocationCode, Runtime } from "@tk-delivery/api-client/generated";
import { startVisiblePolling } from "@tk-delivery/api-client/polling";
import { createApi } from "./api";
import { Icon } from "./Icon";
import { money } from "./money";
import { telegram } from "./telegram";
import type { Locale } from "./types";
import photo from "../../../docs/menu_assets_from_telegram/production_media/khinkali-terracotta.jpg";

const labels = {
  ru: ["Как вам удобно?", "Доставка", "Самовывоз / бронь стола", "Подбара", "Забронировать стол", "Пока не принимаем заказы", "Бесплатно от", "До бесплатной доставки", "Бесплатно", "Сменить способ получения"],
  sr: ["Kako vam odgovara?", "Dostava", "Preuzimanje / rezervacija stola", "Podbara", "Rezerviši sto", "Trenutno ne primamo porudžbine", "Besplatno od", "Do besplatne dostave", "Besplatno", "Promeni način preuzimanja"],
  en: ["How would you like to order?", "Delivery", "Pickup / book a table", "Podbara", "Book a table", "Not taking orders right now", "Free from", "To free delivery", "Free", "Change order type"],
};

export function services(locale: Locale) {
  const [title, delivery, restaurant, area, book, closed, freeFrom, left, free, change] = labels[locale];
  return { title, delivery, restaurant, area, book, closed, freeFrom, left, free, change };
}

export function deliveryTerms(locale: Locale, runtime?: Runtime | null, showRate = false) {
  if (!runtime) return "";
  const text = services(locale);
  if (!showRate && (!runtime.delivery_enabled || !runtime.accepting_orders)) return text.closed;
  if (!runtime.flat_delivery_fee_minor) return text.free;
  const threshold = runtime.delivery_free_from_minor;
  return money(runtime.flat_delivery_fee_minor) + (threshold ? " · " + text.freeFrom + " " + money(threshold) : "");
}

export function ServiceChoice({locale, onLocale, choose}: {
  locale: Locale;
  onLocale: (locale: Locale) => void;
  choose: (code: ActiveLocationCode) => void;
}) {
  const [runtime, setRuntime] = useState<Runtime>();
  const copy = services(locale);
  useEffect(() => {
    window.scrollTo(0, 0);
    telegram()?.BackButton?.hide();
    const api = createApi("delivery");
    return startVisiblePolling(async (signal) => {
      const next = await api.runtime(signal);
      if (!signal.aborted) setRuntime(next);
    }, 10000, true);
  }, []);
  return (
    <main className="service-home">
      <header>
        <strong>Tako Lako</strong>
        <select aria-label="Язык / Jezik / Language" value={locale} onChange={e => onLocale(e.target.value as Locale)}>
          <option value="ru">RU</option><option value="sr">SR</option><option value="en">EN</option>
        </select>
      </header>
      <img src={photo} alt="" fetchPriority="high" width="960" height="540"/>
      <h1>{copy.title}</h1>
      {(["delivery","podbara"] as const).map(code => {
        const delivery = code === "delivery";
        return (
          <button key={code} onClick={() => choose(code)}>
            <Icon name={delivery ? "delivery" : "store"} size={26}/>
            <span>{delivery ? copy.delivery : copy.restaurant}
              <small>{delivery ? deliveryTerms(locale, runtime) : copy.area + " · Temerinska 44"}</small>
            </span>
            <Icon name="chevron-right" size={20}/>
          </button>
        );
      })}
    </main>
  );
}
