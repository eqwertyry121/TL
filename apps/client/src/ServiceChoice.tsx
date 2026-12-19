import { useEffect, useState } from "react";
import type { Runtime } from "@tk-delivery/api-client/generated";
import { startVisiblePolling } from "@tk-delivery/api-client/polling";
import { createApi } from "./api";
import { clientCopy } from "./client-copy";
import { t } from "./i18n";
import { Icon } from "./Icon";
import { money } from "./money";
import { telegram } from "./telegram";
import type { Locale } from "./types";
import khinkali from "../../../docs/menu_assets_from_telegram/production_media/khinkali-terracotta_thumb.jpg";
import khachapuri from "./assets/adzarski-takolako_thumb.jpg";
import ojakhuri from "../../../docs/menu_assets_from_telegram/production_media/adzahuri-sa-mesom_thumb.jpg";

const labels = {
  ru: ["Подбара", "Пока не принимаем заказы", "Бесплатно от", "До бесплатной доставки", "Бесплатно", "Выбрать дату и время"],
  sr: ["Podbara", "Trenutno ne primamo porudžbine", "Besplatno od", "Do besplatne dostave", "Besplatno", "Izaberite datum i vreme"],
  en: ["Podbara", "Not taking orders right now", "Free from", "To free delivery", "Free", "Choose a date and time"],
};

export function services(locale: Locale) {
  const [area, closed, freeFrom, left, free, chooseTime] = labels[locale];
  return { area, closed, freeFrom, left, free, chooseTime };
}

export function deliveryTerms(locale: Locale, runtime?: Runtime | null, showRate = false) {
  if (!runtime) return "";
  const text = services(locale);
  if (!showRate && (!runtime.delivery_enabled || !runtime.accepting_orders)) return text.closed;
  if (!runtime.flat_delivery_fee_minor) return text.free;
  const threshold = runtime.delivery_free_from_minor;
  return money(runtime.flat_delivery_fee_minor) + (threshold ? " · " + text.freeFrom + " " + money(threshold) : "");
}

type LanguageProps = { locale: Locale; onLocale: (locale: Locale) => void };

export function Language({ locale, onLocale }: LanguageProps) {
  return <select className="language" aria-label="Язык / Jezik / Language" value={locale} onChange={e => onLocale(e.target.value as Locale)}>
    <option value="ru">RU</option><option value="sr">SR</option><option value="en">EN</option>
  </select>;
}

export function ServiceTabs({ locale, active, runtime }: {
  locale: Locale;
  active?: "delivery" | "pickup" | "booking";
  runtime?: Runtime;
}) {
  const copy = clientCopy(locale);
  const text = services(locale);
  const tabs = [
    ["delivery", copy.delivery, deliveryTerms(locale, runtime), khinkali, "delivery"],
    ["pickup", copy.pickup, text.area + " · Temerinska 44", khachapuri, "store"],
    ["booking", t(locale, "booking"), text.chooseTime, ojakhuri, "calendar"],
  ] as const;
  return (
    <nav className={active ? "nav" : "destinations"}>
      {tabs.map(([key, label, hint, photo, icon]) => (
        <a key={key} href={"#/" + key} aria-current={active === key ? "page" : undefined}>
          {active ? label : <>
            <span>
              <Icon name={icon} size={25}/>
              <strong>{label}</strong>
              <small>{hint}</small>
            </span>
            <img src={photo} alt="" width={480} height={270} />
          </>}
        </a>
      ))}
    </nav>
  );
}

export function ServiceChoice(props: LanguageProps) {
  const [runtime, setRuntime] = useState<Runtime>();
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
        <h1>Tako Lako</h1>
        <Language {...props} />
      </header>
      <ServiceTabs locale={props.locale} runtime={runtime} />
    </main>
  );
}
