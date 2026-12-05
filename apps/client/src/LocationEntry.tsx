import type { RestaurantLocation } from "@tk-delivery/api-client/generated";
import { reservationLocationName } from "@tk-delivery/api-client/reservation-locations";
import { useEffect, useState } from "react";
import { createApi } from "./api";
import { Icon } from "./Icon";
import { loadLocale } from "./storage";
import { initialLocale } from "./telegram";
import type { Locale } from "./types";

const directoryApi = createApi();

export function locationCopy(locale: Locale) {
  return {
    ru: {
      title: "Выберите точку",
      intro: "У каждого ресторана своё меню",
      mapTitle: "Как добраться",
      map: "На Google Maps",
      change: "Сменить точку",
      pickupOnly: "На Подбаре пока только самовывоз",
      orderLocation: "Чтобы добавить блюда, выберите точку заказа",
      empty: "Меню этой точки пока не опубликовано",
      loading: "Загружаем адреса…",
      retry: "Повторить загрузку",
      error: "Не удалось загрузить адреса",
      overview: "Телеп и Подбара на карте Нови-Сада",
    },
    sr: {
      title: "Izaberite lokaciju",
      intro: "Svaki restoran ima svoj meni",
      mapTitle: "Kako da stignete",
      map: "Otvori Google Maps",
      change: "Promeni lokaciju",
      pickupOnly: "Na Podbari je trenutno dostupno samo lično preuzimanje",
      orderLocation: "Da biste dodali jela, izaberite lokaciju porudžbine",
      empty: "Meni ove lokacije još nije objavljen",
      loading: "Učitavamo adrese…",
      retry: "Pokušaj ponovo",
      error: "Nismo uspeli da učitamo adrese",
      overview: "Telep i Podbara na mapi Novog Sada",
    },
    en: {
      title: "Choose a location",
      intro: "Each restaurant has its own menu",
      mapTitle: "Getting here",
      map: "Open Google Maps",
      change: "Change location",
      pickupOnly: "Podbara currently offers pickup only",
      orderLocation: "To add dishes, choose the order’s location",
      empty: "This location’s menu has not been published yet",
      loading: "Loading addresses…",
      retry: "Try again",
      error: "Could not load addresses",
      overview: "Telep and Podbara on a map of Novi Sad",
    },
  }[locale];
}

export function locationMapURL(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${address}, Novi Sad`)}`;
}

export function LocationEntry({ onSelect }: { onSelect(location: RestaurantLocation): void }) {
  const [locale] = useState(() => loadLocale(initialLocale()));
  const [locations, setLocations] = useState<RestaurantLocation[]>([]);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const copy = locationCopy(locale);
  const showMap = !locations.length || (
    locations.some((location) => location.code === "telep" && location.address === "Koste Abraševića 49") &&
    locations.some((location) => location.code === "podbara" && location.address === "Temerinska 44")
  );

  useEffect(() => {
    const aborter = new AbortController();
    directoryApi.locations(aborter.signal).then(({ locations }) => {
      if (!aborter.signal.aborted) setLocations(locations.filter(({ code }) => code === "telep" || code === "podbara"));
    }).catch(() => { if (!aborter.signal.aborted) setFailed(true); });
    return () => aborter.abort();
  }, [retry]);

  return (
    <main className="location-entry" aria-labelledby="location-entry-title">
      <header className="location-entry-header">
        <p>Tako Lako <span>· Novi Sad</span></p>
        <h1 id="location-entry-title">{copy.title}</h1>
        <p>{copy.intro}</p>
      </header>
      {failed ? <p role="alert">{copy.error} <button type="button" onClick={() => { setFailed(false); setRetry(retry + 1); }}>{copy.retry}</button></p> : !locations.length && <p role="status">{copy.loading}</p>}
      <div className="location-entry-options">
        {locations.map((location) => (
          <button className="location-entry-card" type="button" key={location.code} onClick={() => onSelect(location)}>
            <span className="location-entry-pin"><Icon name="location" size={21} /></span>
            <span className="location-entry-address">
              <strong>{reservationLocationName(location.code, locale, location.name)}</strong>
              <span>{location.address}</span>
            </span>
            <Icon name="chevron-right" size={19} />
          </button>
        ))}
      </div>
      {locations.length > 0 && <section className="location-guide" aria-labelledby="location-map-title">
        <h2 id="location-map-title">{copy.mapTitle}</h2>
        {showMap && <figure className="location-overview">
          <img src={`${import.meta.env.BASE_URL}location-map.webp`} width="800" height="560" alt={copy.overview} />
          <figcaption><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a></figcaption>
        </figure>}
        <nav className="location-map-links" aria-label="Google Maps">
          {locations.map((location) => (
            <a key={location.code} href={locationMapURL(location.address)} target="_blank" rel="noreferrer">
              {reservationLocationName(location.code, locale, location.name)} · {copy.map}
            </a>
          ))}
        </nav>
      </section>}
    </main>
  );
}
