import type { RestaurantLocation } from "@tk-delivery/api-client/generated";
import { reservationLocationName } from "@tk-delivery/api-client/reservation-locations";
import { useEffect, useState } from "react";
import { createApi } from "./api";
import { Icon } from "./Icon";
import { loadLocale } from "./storage";
import { initialLocale } from "./telegram";
import type { Locale } from "./types";

const directoryApi = createApi();

const initialLocations: RestaurantLocation[] = [
  { code: "telep", name: "Telep", address: "Koste Abraševića 49" },
  { code: "podbara", name: "Podbara", address: "Temerinska 44" },
];

export function useLocationDirectory(enabled: boolean) {
  const [locations, setLocations] = useState(initialLocations);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    directoryApi.locations(controller.signal).then((directory) => {
      if (!controller.signal.aborted) setLocations(directory.locations);
    }).catch(() => {
      // The default menu choices remain available during a directory outage.
    });
    return () => controller.abort();
  }, [enabled]);
  return locations;
}

export function locationCopy(locale: Locale) {
  return {
    ru: {
      title: "Выберите точку",
      intro: "Два адреса, два меню",
      mapTitle: "Как добраться",
      change: "Сменить точку",
      pickupOnly: "На Подбаре пока только самовывоз",
      orderLocation: "Чтобы добавить блюда, выберите точку заказа",
      empty: "Меню этой точки пока не опубликовано",
    },
    sr: {
      title: "Izaberite lokaciju",
      intro: "Dve adrese, dva menija",
      mapTitle: "Kako da stignete",
      change: "Promeni lokaciju",
      pickupOnly: "Na Podbari je trenutno dostupno samo lično preuzimanje",
      orderLocation: "Da biste dodali jela, izaberite lokaciju porudžbine",
      empty: "Meni ove lokacije još nije objavljen",
    },
    en: {
      title: "Choose a location",
      intro: "Two addresses, two menus",
      mapTitle: "Getting here",
      change: "Change location",
      pickupOnly: "Podbara currently offers pickup only",
      orderLocation: "To add dishes, choose the order’s location",
      empty: "This location’s menu has not been published yet",
    },
  }[locale];
}

export function locationMapURL(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${address}, Novi Sad`)}`;
}

export function LocationEntry({ locations, onSelect }: {
  locations: RestaurantLocation[];
  onSelect(code: RestaurantLocation["code"]): void;
}) {
  const [locale] = useState(() => loadLocale(initialLocale()));
  const [mapRequested, setMapRequested] = useState(false);
  const copy = locationCopy(locale);
  const showMap = mapRequested && initialLocations.every(({ code, address }) =>
    locations.some((location) => location.code === code && location.address === address));

  return (
    <main className="location-entry">
      <header>
        <p className="location-entry-brand">Tako Lako <span>Novi Sad</span></p>
        <h1>{copy.title}</h1>
        <p>{copy.intro}</p>
      </header>
      {locations.length === 0 ? <p role="status">{copy.empty}</p> : <div className="location-entry-options">
        {locations.map((location) => (
          <button className="location-entry-card" type="button" key={location.code} onClick={() => onSelect(location.code)}>
            <span>
              <strong>{reservationLocationName(location.code, locale, location.name)}</strong>
              <span>{location.address}</span>
            </span>
            <Icon name="chevron-right" size={19} />
          </button>
        ))}
      </div>}
      {locations.length > 0 && <details className="location-guide" onToggle={() => setMapRequested(true)}>
        <summary><Icon name="location" size={19} />{copy.mapTitle}<Icon name="chevron-down" size={17} /></summary>
        <nav className="location-map-links" aria-label="Google Maps">
          {locations.map((location) => (
            <a key={location.code} href={locationMapURL(location.address)} target="_blank" rel="noreferrer">
              {reservationLocationName(location.code, locale, location.name)} · Google Maps
            </a>
          ))}
        </nav>
        {showMap && <figure className="location-overview">
          <img src={`${import.meta.env.BASE_URL}location-map.webp`} width="800" height="560" alt="Telep · Podbara, Novi Sad" />
          <figcaption><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a></figcaption>
        </figure>}
      </details>}
    </main>
  );
}
