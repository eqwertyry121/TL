import { useEffect, useState } from "react";
import { CalendarClock, DoorClosed, DoorOpen } from "lucide-react";
import { startVisiblePolling } from "@tk-delivery/api-client/polling";
import type { MenuLocationCode, ScheduleDay } from "@tk-delivery/api-client/generated";
import type { AdminApi } from "./api";

const locations = [
  { code: "podbara", name: "Подбара", address: "Temerinska 44" },
] as const;

type Hours = { schedule: ScheduleDay[]; manually_closed?: boolean };
type Channel = "delivery" | "pickup" | "booking";
const channels = [["delivery", "Доставка"], ["pickup", "Самовывоз"], ["booking", "Бронь"]] as const;
type ChannelSettings = Partial<Record<Channel, boolean>>;

export function LocationOverview({ api, withAuth, weekday, globalClosure, onResume, onSchedule, confirmClose }: {
  api: AdminApi;
  withAuth<T>(action: (token: string) => Promise<T>): Promise<T>;
  weekday: number;
  globalClosure: boolean;
  onResume(): void;
  onSchedule(location: MenuLocationCode): void;
  confirmClose(name: string): Promise<boolean>;
}) {
  const [address, setAddress] = useState<string>();
  const [hours, setHours] = useState<Partial<Record<MenuLocationCode, Hours>>>({});
  const [services, setServices] = useState<Partial<Record<MenuLocationCode, ChannelSettings>>>({});
  const [busy, setBusy] = useState<MenuLocationCode>();
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (busy) return;
    return startVisiblePolling(async (signal) => {
      const results = await Promise.allSettled([
        withAuth((token) => api.reservationLocations(token, signal)),
        ...locations.flatMap(({ code }) => [
          withAuth((token) => api.schedule(token, code)).then((value) => {
            if (!signal.aborted) setHours((current) => ({ ...current, [code]: value }));
          }),
          withAuth((token) => api.deliveryLocation(token, code)).then(({ enabled }) => {
            if (!signal.aborted) patchServices(code, { delivery: enabled });
          }),
        ]),
      ]);
      if (signal.aborted) return;
      const booking = results[0];
      if (booking.status === "fulfilled" && booking.value) {
        for (const point of booking.value.locations) {
          if (point.code === "podbara") {
            setAddress(point.address);
            patchServices(point.code, { pickup: point.pickup_open, booking: point.is_open });
          }
        }
      }
      if (results.some((result) => result.status === "rejected")) setNotice("Часть настроек не загрузилась. Повторим автоматически.");
      else setNotice((old) => old.startsWith("Часть настроек") ? "" : old);
    }, 15000, true);
  }, [api, busy]);

  function patchServices(code: MenuLocationCode, patch: ChannelSettings) {
    setServices((current) => ({ ...current, [code]: { ...current[code], ...patch } }));
  }

  async function changeService(code: MenuLocationCode, channel: Channel, enabled: boolean) {
    setBusy(code);
    setNotice("");
    try {
      if (channel === "delivery") {
        const result = await withAuth((token) => api.setLocationDeliveryEnabled(token, code, enabled));
        patchServices(code, { delivery: result.enabled });
      } else {
        const { pickup_open, is_open } = await withAuth((token) => channel === "pickup"
          ? api.setPickupLocation(token, code, enabled) : api.setReservationLocation(token, code, enabled));
        patchServices(code, { pickup: pickup_open, booking: is_open });
      }
    } catch {
      setNotice("Не удалось изменить приём. Попробуйте ещё раз.");
    } finally {
      setBusy(undefined);
    }
  }

  async function changeClosure(code: MenuLocationCode, name: string, closed: boolean) {
    setBusy(code);
    setNotice("");
    try {
      if (closed && !(await confirmClose(name))) return;
      const result = await withAuth((token) => api.setLocationDayOff(token, code, closed));
      setHours((current) => ({ ...current, [code]: { ...current[code]!, ...result } }));
      setNotice(closed ? `${name} · точка закрыта` : `${name} · снова по графику`);
    } catch {
      setNotice("Не удалось изменить режим работы. Попробуйте ещё раз.");
    } finally {
      setBusy(undefined);
    }
  }

  return <section className="location-overview" aria-label="Ресторан">
    {globalClosure && <p className="location-warning" role="status">Приём заказов остановлен. <button type="button" onClick={onResume}>Возобновить приём</button></p>}
    <div className="location-cards">
      {locations.map(({ code, name, address: defaultAddress }) => {
        const current = hours[code];
        const today = current?.schedule.find((day) => day.day_of_week === weekday);
        const closed = current?.manually_closed === true;
        const off = closed || today?.closed;
        return <article className="location-card" key={code}>
          <header><h3>{name}</h3><p>{address || defaultAddress}</p></header>
          <div className={`location-hours${off ? " is-off" : ""}`}>
            <CalendarClock size={20} aria-hidden="true" />
            <div><span>{closed ? "Режим работы" : "Сегодня"}</span><strong>{closed ? "Закрыта вручную" : off ? "Выходной" : today ? `${today.open_time}–${today.close_time}` : "—"}</strong>
              {!off && today && <small>Заказы до {today.order_cutoff_time}</small>}
            </div>
          </div>
          <div className="location-actions">
            <button type="button" onClick={() => onSchedule(code)}>Изменить график</button>
            <button type="button" className={closed ? "location-reopen" : "location-close"} disabled={Boolean(busy) || !current}
              onClick={() => void changeClosure(code, name, !closed)}>
              {closed ? <DoorOpen size={17} aria-hidden="true" /> : <DoorClosed size={17} aria-hidden="true" />}
              {closed ? "Открыть точку" : "Закрыть точку"}
            </button>
          </div>
          <div className="location-channels" aria-label={`Приём · ${name}`}>
            {channels.map(([channel, label]) => {
              const enabled = services[code]?.[channel];
              return <button type="button" role="switch" aria-label={`${name} · ${label}`} aria-checked={enabled === true}
                key={channel} className="location-switch" disabled={Boolean(busy) || enabled === undefined}
                onClick={() => void changeService(code, channel, !enabled)}>
                {label}<span className="location-switch-track" aria-hidden="true" />
              </button>;
            })}
          </div>
        </article>;
      })}
    </div>
    {notice && <p className="muted" role="status">{notice}</p>}
  </section>;
}
