import { useEffect, useState } from "react";
import type { Runtime } from "@tk-delivery/api-client/generated";
import { startVisiblePolling } from "@tk-delivery/api-client/polling";
import { createApi } from "./api";
import { clientCopy } from "./client-copy";
import chef from "./assets/tako-lako-chef.webp";
import { t } from "./i18n";
import { Icon } from "./Icon";
import { money } from "./money";
import { telegram } from "./telegram";
import type { Locale } from "./types";

const restaurantAddress = "Temerinska 44";

const labels = {
  ru: ["Пока не принимаем заказы", "Доставка бесплатная от", "До бесплатной доставки", "Бесплатно"],
  sr: ["Trenutno ne primamo porudžbine", "Besplatna dostava od", "Do besplatne dostave", "Besplatno"],
  en: ["Not taking orders right now", "Free delivery from", "To free delivery", "Free"],
};

export function services(locale: Locale) {
  const [closed, freeFrom, left, free] = labels[locale];
  return { closed, freeFrom, left, free };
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
  const tabs = [
    ["delivery", copy.delivery, deliveryTerms(locale, runtime), "delivery"],
    ["pickup", copy.pickup, restaurantAddress, "store"],
    ["booking", t(locale, "booking"), restaurantAddress, "calendar"],
  ] as const;
  return (
    <nav className={active ? "nav" : "destinations"}>
      {tabs.map(([key, label, hint, icon]) => (
        <a key={key} href={"#/" + key} aria-current={active === key ? "page" : undefined}>
          {active ? label : <>
            <Icon className="service-symbol" name={icon} size={26}/>
            <span>
              <strong>{label}</strong>
              {key === "delivery" ? <small>{hint}</small> : <b>{hint}</b>}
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
        <img className="feast" aria-hidden="true" alt="" src={chef} width={1190} height={850} fetchPriority="high" />
        <h1>Tako Lako</h1>
        <Language {...props}/>
      </header>
      <ServiceTabs locale={props.locale} runtime={runtime} />
    </main>
  );
}
