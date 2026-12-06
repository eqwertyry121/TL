import { useEffect, useState } from "react";
import type { MenuLocationCode, ReservationLocation, StaffMember } from "@tk-delivery/api-client/generated";
import type { AdminApi, DeliveryLocationSettings, FulfillmentHealth } from "./api";

const locations = ["telep", "podbara"] as const;
const names = { telep: "Телеп", podbara: "Подбара" };
type WithAuth = <T>(action: (token: string) => Promise<T>) => Promise<T>;

export function FulfillmentLocations({ api, withAuth }: { api: AdminApi; withAuth: WithAuth }) {
  const [delivery, setDelivery] = useState<DeliveryLocationSettings[]>([]);
  const [booking, setBooking] = useState<ReservationLocation[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [health, setHealth] = useState<FulfillmentHealth[]>([]);
  const [draft, setDraft] = useState<DeliveryLocationSettings>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [healthError, setHealthError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    withAuth((token) => Promise.all([
      Promise.all(locations.map((code) => api.deliveryLocation(token, code))),
      api.reservationLocations(token),
      api.staff(token),
    ])).then(([settings, reservations, employees]) => {
      if (!active) return;
      setDelivery(settings);
      setBooking(reservations.locations);
      setStaff(employees.staff.filter((member) => member.role === "KITCHEN" && member.active));
      setLoadError("");
    }).catch(() => {
      if (active) setLoadError("Не удалось загрузить настройки точек.");
    });
    withAuth((token) => api.fulfillmentHealth(token)).then((report) => {
      if (!active) return;
      setHealth(report.locations);
      setHealthError(false);
    }).catch(() => {
      if (active) setHealthError(true);
    });
    return () => { active = false; };
  }, [api, loadAttempt]);

  async function save(action: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try {
      await action();
      setNotice("Сохранено");
    } catch {
      setNotice("Не удалось сохранить настройки. Проверьте значения и повторите.");
    } finally {
      setBusy(false);
    }
  }

  function patch(code: MenuLocationCode, change: Partial<DeliveryLocationSettings>) {
    setDelivery((current) => current.map((entry) => entry.location === code ? { ...entry, ...change } : entry));
  }

  function saveDelivery(next: DeliveryLocationSettings) {
    void save(async () => {
      const saved = await withAuth((token) => api.updateDeliveryLocation(token, next));
      patch(saved.location, saved);
      setDraft(undefined);
    });
  }

  return <section className="stack" aria-label="Управление точками">
    {delivery.map((entry) => {
      const code = entry.location;
      const point = booking.find((location) => location.code === code);
      const editing = draft?.location === code;
      return <article className="panel stack" key={code}>
        <h2>{names[code]}</h2>
        <p className="muted">{point?.address}</p>
        {health.filter((row) => row.location === code).map((row) => <p key={row.fulfillment_type}>
          {row.fulfillment_type === "delivery" ? `Доставка · отменено за 30 дней: ${row.cancelled}` :
            `Самовывоз · просрочено: готовность ${row.waiting_ready}, выдача ${row.waiting_pickup}. Поздние отметки за 30 дней: готово ${row.late_ready}, забрано ${row.late_pickup}. Отменено: ${row.cancelled}.`}
        </p>)}
        <div className="actions">
          <button type="button" disabled={busy || editing} onClick={() => saveDelivery({ ...entry, enabled: !entry.enabled })}>
            {entry.enabled ? "Приостановить доставку" : "Включить доставку"}
          </button>
          {point && <span>Самовывоз {point.pickup_open ? "открыт" : "закрыт"} · Бронь {point.is_open ? "открыта" : "закрыта"}</span>}
          <button type="button" onClick={() => setDraft(editing ? undefined : entry)}>{editing ? "Закрыть настройки" : "Настройки доставки"}</button>
        </div>
        {editing && <form className="stack" onSubmit={(event) => { event.preventDefault(); saveDelivery(draft); }}>
          {(["open_time", "cutoff_time"] as const).map((key) => <label key={key}>
            {key === "open_time" ? "Приём с" : "Приём до"}
            <input required type="time" value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
          </label>)}
          {([
            ["fee_minor", "Цена доставки, RSD", 100], ["minimum_minor", "Минимум заказа, RSD", 100], ["prep_minutes", "Подготовка, мин", 1],
          ] as const).map(([key, title, units]) => <label key={key}>{title}
            <input required type="number" min={units === 1 ? 5 : 0} max={units === 1 ? 180 : undefined} step={1 / units}
              value={draft[key] / units} onChange={(event) => setDraft({ ...draft, [key]: Math.round(event.target.valueAsNumber * units) })} />
          </label>)}
          <button className="primary" disabled={busy}>Сохранить доставку</button>
        </form>}
      </article>;
    })}
    {staff.length > 0 && <div className="panel stack">
      <h2>Доступ к кухням</h2>
      {staff.map((member) => {
        const assigned = member.kitchen_locations ?? [...locations];
        const selection = assigned.length === 2 ? "both" : assigned[0];
        return <label key={member.id}>{member.display_label}
          <select value={selection} disabled={busy} onChange={(event) => {
            const value = event.target.value;
            const kitchen_locations = value === "podbara" ? ["podbara" as const] :
              value === "telep" ? ["telep" as const] : [...locations];
            void save(async () => {
              const updated = await withAuth((token) => api.updateStaff(token, member.id, {
                display_label: member.display_label, role: "KITCHEN", active: true, kitchen_locations,
              }));
              setStaff((current) => current.map((employee) => employee.id === updated.id ? updated : employee));
            });
          }}>
            <option value="both">Обе кухни</option>
            <option value="telep">Телеп</option>
            <option value="podbara">Подбара</option>
          </select>
        </label>;
      })}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {(loadError || healthError) && <div role="status">
      <p>{loadError || "Не удалось обновить статистику заказов."}</p>
      <button type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Повторить загрузку</button>
    </div>}
  </section>;
}
