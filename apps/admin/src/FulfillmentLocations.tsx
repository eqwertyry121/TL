import { useEffect, useState } from "react";
import type { ActiveLocationCode, StaffMember } from "@tk-delivery/api-client/generated";
import type { AdminApi, DeliveryLocationSettings, FulfillmentHealth } from "./api";


type WithAuth = <T>(action: (token: string) => Promise<T>) => Promise<T>;

export function FulfillmentLocations({ api, withAuth, code }: { code: ActiveLocationCode; api: AdminApi; withAuth: WithAuth }) {
  const [delivery, setDelivery] = useState<DeliveryLocationSettings>();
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
      code === "delivery" ? api.deliveryLocation(token, code) : undefined,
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
  }, [api, loadAttempt, code]);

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

  async function saveDelivery(next: DeliveryLocationSettings) {
    await save(async () => {
      const saved = await withAuth(token => api.updateDeliveryLocation(token, { ...next, preserve_enabled: true }));
      setDelivery(saved);
      setDraft(undefined);
    });
  }

  return <section className="stack" aria-label="Управление заказами">
    {delivery && !draft && <>
      <p>Доставка · {delivery.fee_minor} RSD{delivery.free_from_minor > 0 && " · Бесплатно от " + delivery.free_from_minor + " RSD"}</p>
      <p>Забор заказов · {delivery.dispatch_address || "Адрес не задан"}</p>
      <p>Приём заказов · {delivery.open_time}–{delivery.cutoff_time} · подготовка от {delivery.prep_minutes} мин</p>
      <button type="button" onClick={() => setDraft(delivery)}>Изменить условия</button>
    </>}
    {draft && <form className="stack" onSubmit={event => { event.preventDefault(); void saveDelivery(draft); }}>
      <label>Адрес кухни для курьера
        <input maxLength={240} value={draft.dispatch_address} onChange={e => setDraft({...draft, dispatch_address:e.target.value})}/>
      </label>
      <div className="form-grid">
        <label>Приём с<input type="time" required value={draft.open_time} onChange={e => setDraft({...draft, open_time:e.target.value})}/></label>
        <label>Приём до<input type="time" required value={draft.cutoff_time} onChange={e => setDraft({...draft, cutoff_time:e.target.value})}/></label>
      </div>
      {([
        ["fee_minor", "Доставка, RSD"], ["free_from_minor", "Бесплатно от, RSD"], ["prep_minutes", "Подготовка, мин"],
      ] as const).map(([key, label]) => <label key={key}>{label}
        <input type="number" inputMode="numeric" required step={1} min={key === "prep_minutes" ? 5 : 0}
          max={key === "prep_minutes" ? 180 : 10000000} value={Number.isFinite(draft[key]) ? draft[key] : ""}
          onChange={e => setDraft({...draft,[key]:e.target.valueAsNumber})}/>
      </label>)}
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>Отмена</button>
        <button className="primary" disabled={busy}>Сохранить</button>
      </div>
    </form>}
    {health.filter(row => row.location === code).map(row => <p key={row.fulfillment_type}>
      За 30 дней · отменено {row.cancelled}
      {row.fulfillment_type === "pickup" && <> · поздно отмечена готовность {row.late_ready}, выдача {row.late_pickup}. Сейчас ждут готовности {row.waiting_ready}, выдачи {row.waiting_pickup}.</>}
    </p>)}
    {staff.length > 0 && <div className="panel stack">
      <h2>Доступ к кухне</h2>
      {staff.map((member) => {
        const assigned = member.kitchen_locations ?? [];
        const granted = assigned.includes(code);
        return <div className="actions" key={member.id}>{member.display_label}
          {granted && assigned.length === 1 ? <span>Доступ есть</span> :
            <button type="button" disabled={busy} onClick={() => {
              const kitchen_locations = granted ? assigned.filter(value => value !== code) : [...assigned, code];
              void save(async () => {
                const updated = await withAuth(token => api.updateStaff(token, member.id, {
                  display_label: member.display_label, role: "KITCHEN", active: true, kitchen_locations,
                }));
                setStaff(current => current.map(employee => employee.id === updated.id ? updated : employee));
              });
            }}>{granted ? "Убрать доступ" : "Дать доступ"}</button>}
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
