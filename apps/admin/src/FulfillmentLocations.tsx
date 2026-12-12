import { useEffect, useState } from "react";
import type { MenuLocationCode, StaffMember } from "@tk-delivery/api-client/generated";
import type { AdminApi, DeliveryLocationSettings, FulfillmentHealth } from "./api";

const locations = ["podbara"] as const;

type WithAuth = <T>(action: (token: string) => Promise<T>) => Promise<T>;

export function FulfillmentLocations({ api, withAuth }: { api: AdminApi; withAuth: WithAuth }) {
  const [delivery, setDelivery] = useState<DeliveryLocationSettings[]>([]);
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
      api.staff(token),
    ])).then(([settings, employees]) => {
      if (!active) return;
      setDelivery(settings);
      setStaff(employees.staff.filter((member) => member.role === "KITCHEN" && member.active));
      setLoadError("");
    }).catch(() => {
      if (active) setLoadError("Не удалось загрузить настройки.");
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

  return <section className="stack" aria-label="Управление заказами">
    {delivery.map((entry) => {
      const code = entry.location;
      const editing = draft?.location === code;
      return <article className="panel stack" key={code}>
        <h2>Доставка и самовывоз</h2>
        {health.filter((row) => row.location === code).map((row) => <p key={row.fulfillment_type}>
          {row.fulfillment_type === "delivery" ? `Доставка · отменено за 30 дней: ${row.cancelled}` :
            `Самовывоз · просрочено: готовность ${row.waiting_ready}, выдача ${row.waiting_pickup}. Поздние отметки за 30 дней: готово ${row.late_ready}, забрано ${row.late_pickup}. Отменено: ${row.cancelled}.`}
        </p>)}
        <div className="actions">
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
      <h2>Доступ к кухне</h2>
      {staff.map((member) => {
        const assigned = member.kitchen_locations ?? [];
        return <div className="actions" key={member.id}>{member.display_label}
          {assigned.includes("podbara") ? <span>Доступ есть</span> : <button type="button" disabled={busy} onClick={() => {
            const kitchen_locations: MenuLocationCode[] = [...assigned, "podbara"];
            void save(async () => {
              const updated = await withAuth((token) => api.updateStaff(token, member.id, {
                display_label: member.display_label, role: "KITCHEN", active: true, kitchen_locations,
              }));
              setStaff((current) => current.map((employee) => employee.id === updated.id ? updated : employee));
            });
          }}>Открыть доступ к Подбаре</button>}
        </div>;
      })}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {(loadError || healthError) && <div role="status">
      <p>{loadError || "Не удалось обновить статистику заказов."}</p>
      <button type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Повторить загрузку</button>
    </div>}
  </section>;
}
