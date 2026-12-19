import { useEffect, useState } from "react";
import { CalendarClock, DoorClosed, DoorOpen } from "lucide-react";
import { startVisiblePolling } from "@tk-delivery/api-client/polling";
import type { ActiveLocationCode, ScheduleDay } from "@tk-delivery/api-client/generated";
import type { AdminApi } from "./api";


type Hours = { schedule: ScheduleDay[]; manually_closed?: boolean };
type Channel = "delivery" | "pickup" | "booking" | "terminal";
const channels = [
  ["delivery", "Приём заказов"],
  ["pickup", "Самовывоз"],
  ["booking", "Бронь"],
  ["terminal", "Оплата картой"],
] as const;
type ChannelSettings = Partial<Record<Channel, boolean>>;

export function LocationOverview({
  api, code,
  withAuth,
  weekday,
  globalClosure,
  onResume,
  onSchedule,
  confirmClose,
}: {
  api: AdminApi;
  code: ActiveLocationCode;
  withAuth<T>(action: (token: string) => Promise<T>): Promise<T>;
  weekday: number;
  globalClosure: boolean;
  onResume(): void;
  onSchedule(): void;
  confirmClose(name: string): Promise<boolean>;
}) {
  const delivery = code === "delivery";
  const name = delivery ? "Доставка" : "Подбара";
  const [address, setAddress] = useState<string>();
  const [hours, setHours] = useState<Hours>();
  const [services, setServices] = useState<ChannelSettings>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [incomplete, setIncomplete] = useState(false);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (busy) return;
    return startVisiblePolling(
      async (signal) => {
        const result = await Promise.allSettled([
          withAuth((token) => api.schedule(token, code)).then((value) => {
            if (signal.aborted) return;
            setHours(value);
            patchServices({terminal: value.terminal_enabled});
          }),
          delivery ? withAuth((token) => api.deliveryLocation(token, code)).then(({ enabled }) => {
            if (!signal.aborted) patchServices({ delivery: enabled });
          }) : withAuth((token) => api.reservationLocations(token, signal)).then(({ locations }) => {
            if (signal.aborted) return;
            const point = locations.find((item) => item.code === code);
            if (!point) throw new Error("Missing restaurant settings");
            setAddress(point.address);
            patchServices({ pickup: point.pickup_open, booking: point.is_open });
          }),
        ]);
        if (!signal.aborted) setIncomplete(result.some((entry) => entry.status === "rejected"));
      },
      15000,
      true,
    );
  }, [api, busy, attempt, code]);

  function patchServices(patch: ChannelSettings) {
    setServices((current) => ({ ...current, ...patch }));
  }

  async function changeService(channel: Channel, enabled: boolean) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (channel === "terminal") {
        const result = await withAuth((token) => api.setTerminal(token, code, enabled));
        patchServices({terminal:result.terminal_enabled});
      } else if (channel === "delivery") {
        const result = await withAuth((token) => api.setLocationDeliveryEnabled(token, code, enabled));
        patchServices({ delivery: result.enabled });
      } else {
        const point = await withAuth((token) =>
          channel === "pickup"
            ? api.setPickupLocation(token, code, enabled)
            : api.setReservationLocation(token, code, enabled),
        );
        patchServices({ [channel]: channel === "pickup" ? point.pickup_open : point.is_open });
      }
    } catch {
      setNotice("Не удалось сохранить. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  }

  async function changeClosure(closed: boolean) {
    if (busy || !hours) return;
    setBusy(true);
    setNotice("");
    try {
      if (closed && !(await confirmClose(name))) return;
      const result = await withAuth((token) => api.setLocationDayOff(token, code, closed));
      setHours({ ...hours, manually_closed: result.manually_closed });
    } catch {
      setNotice("Не удалось изменить режим работы. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  }

  const today = hours?.schedule.find((day) => day.day_of_week === weekday);
  const closed = hours?.manually_closed === true;
  const off = closed || today?.closed;
  return (
    <section className="location-overview" aria-label="Ресторан">
      {globalClosure && (
        <p className="location-warning" role="status">
          Приём заказов остановлен.{" "}
          <button type="button" onClick={onResume}>
            Возобновить приём
          </button>
        </p>
      )}
      <div className="location-cards">
        <article className="location-card">
          <header>
            <h3>{name}</h3>
            {!delivery && <p>{address || "Temerinska 44"}</p>}
          </header>
          <div className={`location-hours${off ? " is-off" : ""}`}>
            <CalendarClock size={20} aria-hidden="true" />
            <div>
              <span>{closed ? "Режим работы" : "Сегодня"}</span>
              <strong>
                {closed
                  ? "Закрыта вручную"
                  : off
                    ? "Выходной"
                    : today
                      ? `${today.open_time}–${today.close_time}`
                      : "—"}
              </strong>
              {!off && today && <small>Заказы до {today.order_cutoff_time}</small>}
            </div>
          </div>
          <div className="location-actions">
            <button type="button" onClick={onSchedule}>
              Изменить график
            </button>
            {(!delivery || closed) && <button
              type="button"
              className={closed ? "location-reopen" : "location-close"}
              disabled={busy || !hours}
              onClick={() => void changeClosure(!closed)}
            >
              {closed ? (
                <DoorOpen size={17} aria-hidden="true" />
              ) : (
                <DoorClosed size={17} aria-hidden="true" />
              )}
              {closed ? "Открыть точку" : "Закрыть точку"}
            </button>}
          </div>
          <div className="location-channels" aria-label={`Приём · ${name}`}>
            {channels.filter(([channel]) => channel === "terminal" || (channel === "delivery") === delivery).map(([channel, label]) => {
              const enabled = services[channel];
              return (
                <button
                  type="button"
                  role="switch"
                  aria-label={`${name} · ${label}`}
                  aria-checked={enabled === true}
                  key={channel}
                  className="location-switch"
                  disabled={busy || enabled === undefined}
                  onClick={() => void changeService(channel, !enabled)}
                >
                  {label}
                  <span className="location-switch-track" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </article>
      </div>
      {incomplete && (
        <p className="location-warning" role="status">
          Часть настроек не загрузилась.{" "}
          <button type="button" disabled={busy} onClick={() => retry((n) => n + 1)}>
            Повторить
          </button>
        </p>
      )}
      {notice && (
        <p className="muted" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
