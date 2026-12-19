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

const labels = {
  ru: ["Подбара", "Пока не принимаем заказы", "Доставка бесплатная от", "До бесплатной доставки", "Бесплатно", "Выбрать дату и время"],
  sr: ["Podbara", "Trenutno ne primamo porudžbine", "Besplatna dostava od", "Do besplatne dostave", "Besplatno", "Izaberite datum i vreme"],
  en: ["Podbara", "Not taking orders right now", "Free delivery from", "To free delivery", "Free", "Choose a date and time"],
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
  const offer = threshold ? text.freeFrom + " " + new Intl.NumberFormat("ru-RU").format(threshold) : "";
  if (!showRate) return offer;
  return money(runtime.flat_delivery_fee_minor) + (offer ? " · " + offer + " RSD" : "");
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
    ["delivery", copy.delivery, deliveryTerms(locale, runtime), "delivery"],
    ["pickup", copy.pickup, text.area + " · Temerinska 44", "store"],
    ["booking", t(locale, "booking"), text.chooseTime, "calendar"],
  ] as const;
  return (
    <nav className={active ? "nav" : "destinations"}>
      {tabs.map(([key, label, hint, icon]) => (
        <a key={key} href={"#/" + key} aria-current={active === key ? "page" : undefined}>
          {active ? label : <>
            <Icon className="service-symbol" name={icon} size={26}/>
            <span>
              <strong>{label}</strong>
              <small>{hint}</small>
            </span>
            <Icon name="chevron-right" size={20}/>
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
        <div className="brand"><h1>Tako Lako</h1><Language {...props}/></div>
        <div className="feast" aria-hidden="true">
          <span className="bread"/><span className="stew"/><span className="salad"/>
          <span className="khinkali"/><span className="khinkali"/>
        </div>
      </header>
      <ServiceTabs locale={props.locale} runtime={runtime} />
    </main>
  );
}
