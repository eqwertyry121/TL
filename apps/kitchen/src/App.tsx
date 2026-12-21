import { laneSwipe } from "@tk-delivery/staff-core";
import type { Order, Role } from "@tk-delivery/api-client/generated";
import { createSingleFlightAuthRetry } from "@tk-delivery/api-client/auth-retry";
import { installPerformanceBeacon } from "@tk-delivery/api-client/performance";
import { isOwnerTelegramId, roleLinks } from "@tk-delivery/api-client/role-switch";
import { clientLabel, createStaffApi, isAuthError, money, openTelegramLink, problemLink, sameOrderSnapshot, startVisiblePolling, telegramUserLink } from "@tk-delivery/staff-core";
import { AlertTriangle, Check, ChevronDown, Clock3, MoreVertical, RefreshCw, WifiOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

const api = createStaffApi("KITCHEN");
const kitchenSeenOrdersKey = "tk-kitchen-seen-orders-v2";
const notificationSoundUrl = `${import.meta.env.BASE_URL}new-order-notification.mp3`;
const devSandbox = import.meta.env.VITE_DEV_SANDBOX === "true";
let notificationAudioContext: AudioContext | null = null;
let notificationAudioBuffer: AudioBuffer | null = null;
let notificationAudioBufferPromise: Promise<AudioBuffer> | null = null;
let pendingNotificationSound = false;
let notificationSoundPlayingUntil = 0;
type ConfirmDialogState = {
  title: string;
  confirmLabel: string;
  resolve(confirmed: boolean): void;
};

export function App() {
  const [token, setToken] = useState("");
  const [telegramUserId, setTelegramUserId] = useState<number | undefined>();
  const [orders, setOrders] = useState<Order[]>([]);
  const lastUpdatedRef = useRef<Date | null>(null);
  const [offline, setOffline] = useState(false);
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState("");
  const actionLock = useRef(false);
  const revision = useRef(0);
  const gestures = useRef(laneSwipe((next) => setActiveWindow(next ? "delivery" : "pickup"))).current;
  const [etaBusy, setEtaBusy] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [activeWindow, setActiveWindow] = useState<"delivery" | "pickup">("pickup");

  const seenIdsRef = useRef(loadSeenOrderIds(kitchenSeenOrdersKey));
  const notifiedIds = useRef(new Set<string>());
  const dueAlertedIds = useRef(new Set<string>());
  const [seenIds, setSeenIds] = useState<Set<string>>(() => new Set(seenIdsRef.current));
  const authRetry = useMemo(() => createSingleFlightAuthRetry({
    authenticate,
    isAuthError,
  }), []);

  const deliveryOrders = useMemo(() => orders.filter((order) => order.fulfillment_type !== "pickup" && order.fulfillment_status === "NEW"), [orders]);
  const pickupOrders = useMemo(() => orders.filter((order) => order.fulfillment_type === "pickup" && order.fulfillment_status === "NEW"), [orders]);
  const pickupReadyOrders = useMemo(() => orders.filter(isPickupReady), [orders]);
  const sortedDeliveryOrders = useMemo(() => [...deliveryOrders].sort((a, b) => new Date(a.delivery_target_at || a.created_at).getTime() - new Date(b.delivery_target_at || b.created_at).getTime() || new Date(a.created_at).getTime() - new Date(b.created_at).getTime()), [deliveryOrders]);
  const sortedPickupOrders = useMemo(() => [...pickupOrders].sort((a, b) => pickupTimestamp(a) - pickupTimestamp(b)), [pickupOrders]);
  const sortedPickupReadyOrders = useMemo(() => [...pickupReadyOrders].sort((a, b) => new Date(a.ready_at || a.created_at).getTime() - new Date(b.ready_at || b.created_at).getTime()), [pickupReadyOrders]);

  useEffect(() => installPerformanceBeacon("kitchen", () => "orders"), []);
  useEffect(() => {
    const checkDueOrders = () => {
      const dueOrders = sortedPickupOrders.filter((order) => pickupCookTimestamp(order) <= Date.now());
      const dueNow = dueOrders.filter((order) => !dueAlertedIds.current.has(order.id));
      dueOrders.forEach((order) => dueAlertedIds.current.add(order.id));
      if (dueNow.length) playBeep();
    };
    checkDueOrders();
    const timer = window.setInterval(checkDueOrders, 15000);
    return () => window.clearInterval(timer);
  }, [sortedPickupOrders]);

  function markSeen(order: Order) {
    const key = seenKey(order);
    if (seenIdsRef.current.has(key)) return;
    const next = new Set(seenIdsRef.current);
    next.add(key);
    seenIdsRef.current = next;
    setSeenIds(next);
    saveSeenOrderIds(kitchenSeenOrdersKey, next);
  }

  function applySession(session: Awaited<ReturnType<typeof api.authenticate>>) {
    setToken(session.token);
    setTelegramUserId(session.telegram_user_id);
    setOffline(false);
    return session.token;
  }

  async function authenticate() {
    return applySession(await api.authenticate("KITCHEN"));
  }

  async function refreshAuth() {
    return authRetry.refreshAuth();
  }

  async function withAuth<T>(action: (authToken: string) => Promise<T>, authToken = token): Promise<T> {
    return authRetry.withAuth(action, authToken);
  }

  function askConfirm(input: Omit<ConfirmDialogState, "resolve">): Promise<boolean> {
    return new Promise((resolve) => setConfirmDialog({ ...input, resolve }));
  }

  function closeConfirm(confirmed: boolean) {
    confirmDialog?.resolve(confirmed);
    setConfirmDialog(null);
  }

  async function refresh(signal?: AbortSignal, authToken = token) {
    const request = ++revision.current;
    try {
      const response = await withAuth((currentToken) => api.listKitchenOrders(currentToken, signal), authToken);
      if (signal?.aborted || request !== revision.current) return;
      const incoming = response.orders.filter((order) => !seenIdsRef.current.has(seenKey(order)) && !notifiedIds.current.has(seenKey(order)));
      response.orders.forEach((order) => notifiedIds.current.add(seenKey(order)));
      incoming.filter((order) => order.fulfillment_type === "pickup" && order.fulfillment_status === "NEW" && pickupCookTimestamp(order) <= Date.now())
        .forEach((order) => dueAlertedIds.current.add(order.id));
      if (incoming.length) playBeep();
      setOrders((current) => sameOrderSnapshot(current, response.orders) ? current : response.orders);
      lastUpdatedRef.current = new Date();
      setOffline(false);
    } catch {
      if (signal?.aborted || request !== revision.current) return;
      setOffline(true);
    }
  }

  useEffect(() => {
    let stopped = false;
    api.bootstrap("KITCHEN").then((response) => {
      if (stopped) return;
      applySession(response.session);
      setOrders(response.orders);
      if ((response.kitchen_locations?.includes("delivery") && !response.kitchen_locations.includes("podbara")) ||
          (response.orders.length && response.orders.every(order => order.fulfillment_type === "delivery"))) {
        setActiveWindow("delivery");
      }
      lastUpdatedRef.current = new Date();
    }).catch(() => setOffline(true));
    return () => {
      stopped = true;
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    return startVisiblePolling((signal) => refresh(signal), 5000);
  }, [token]);

  useEffect(() => {
    void unlockNotificationSound();
    void requestWakeLock();

    const unlockOnInteraction = () => {
      void unlockNotificationSound();
      void requestWakeLock();
    };
    const unlockOnVisible = () => {
      if (!document.hidden) {
        void unlockNotificationSound();
        void requestWakeLock();
      }
    };

    window.addEventListener("pointerdown", unlockOnInteraction, { once: true, passive: true });
    window.addEventListener("keydown", unlockOnInteraction, { once: true });
    document.addEventListener("visibilitychange", unlockOnVisible);
    window.addEventListener("focus", unlockOnVisible);

    return () => {
      window.removeEventListener("pointerdown", unlockOnInteraction);
      window.removeEventListener("keydown", unlockOnInteraction);
      document.removeEventListener("visibilitychange", unlockOnVisible);
      window.removeEventListener("focus", unlockOnVisible);
    };
  }, []);

  async function markReady(order: Order) {
    const pickup = order.fulfillment_type === "pickup";
    if (actionLock.current) return;
    actionLock.current = true;
    const confirmed = await askConfirm({
      title: pickup ? `Заказ #${order.public_number} готов?` : `Передать заказ #${order.public_number} курьеру?`,
      confirmLabel: pickup ? "Готов к самовывозу" : "Передать курьеру",
    });
    if (!confirmed) { actionLock.current = false; return; }
    markSeen(order);
    setBusy(order.id);
    setActionError("");
    try {
      const updated = await withAuth((authToken) => api.markReady(authToken, order.id, `ready-${order.id}-${order.version}`, order.version));
      markSeen(updated);
      ++revision.current;
      setOrders((current) => pickup
        ? current.map((entry) => entry.id === updated.id ? updated : entry)
        : current.filter((entry) => entry.id !== order.id));
    } catch (err) {
      setActionError(staffActionErrorText(err));
      await refresh();
    } finally {
      actionLock.current = false;
      setBusy("");
    }
  }

  async function estimateReady(order: Order, minutes?: number, estimatedReadyAt?: string) {
    if (etaBusy || order.fulfillment_type !== "delivery" || order.fulfillment_status !== "NEW") return;
    const target = estimatedReadyAt || new Date(Date.now() + (minutes || 30) * 60000).toISOString();
    if (order.estimated_ready_at && Math.abs(new Date(order.estimated_ready_at).getTime() - new Date(target).getTime()) < 60000) return;
    setEtaBusy(`${order.id}:${minutes || "target"}`);
    setActionError("");
    try {
      const updated = await withAuth((authToken) => api.estimateKitchenReady(authToken, order.id, {
        ...(estimatedReadyAt ? { estimated_ready_at: estimatedReadyAt } : { ready_in_minutes: minutes }),
        expected_version: order.version,
      }, `eta-${order.id}-${order.version}-${minutes || estimatedReadyAt}`));
      ++revision.current;
      setOrders((current) => current.map((entry) => entry.id === updated.id ? updated : entry));
    } catch (err) {
      setActionError(staffActionErrorText(err));
      await refresh();
    } finally {
      setEtaBusy("");
    }
  }

  async function markPickupCollected(order: Order) {
    const terminal = order.payment_method === "terminal";
    const collect = terminal || (order.payment_method === "cash" && order.payment_status !== "PAID");
    if (actionLock.current) return;
    actionLock.current = true;
    const confirmed = await askConfirm({
      title: collect ? `Заказ #${order.public_number} · ${money(order.total_minor)}\n${terminal ? "Терминал подтвердил оплату?" : "Наличные получены?"}` : `Заказ #${order.public_number} забран?`,
      confirmLabel: collect ? "Забран и оплачен" : "Забран",
    });
    if (!confirmed) { actionLock.current = false; return; }
    markSeen(order);
    setBusy(order.id);
    setActionError("");
    try {
      await withAuth((authToken) => api.markPickupCollected(authToken, order.id, `picked-up-${order.id}-${order.version}`, order.version, terminal));
      ++revision.current;
      setOrders((current) => current.filter((entry) => entry.id !== order.id));
    } catch (err) {
      setActionError(staffActionErrorText(err));
      await refresh();
    } finally {
      actionLock.current = false;
      setBusy("");
    }
  }

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>Кухня{devSandbox && <span className="dev-environment-badge">DEV</span>}</h1>
          <LastUpdatedText valueRef={lastUpdatedRef} empty="Ожидание заказов" prefix="Обновлено" />
        </div>
        <button className="icon" onClick={() => void refresh()} aria-label="Обновить"><RefreshCw size={20} /></button>
      </header>
      {offline && <div className="status bad"><WifiOff size={18} /><span>Нет связи с сервером</span></div>}
      {actionError && <div className="status bad"><AlertTriangle size={18} /><span>{actionError}</span></div>}
      {isOwnerTelegramId(telegramUserId) && <OwnerRoleSwitch activeRole="KITCHEN" />}
      <nav className="kitchen-window-tabs" aria-label="Тип заказов">
        <button aria-pressed={activeWindow === "pickup"} className={activeWindow === "pickup" ? "active" : ""} onClick={() => setActiveWindow("pickup")}>САМОВЫВОЗ <b>{[...sortedPickupOrders, ...sortedPickupReadyOrders].length}</b></button>
        <button aria-pressed={activeWindow === "delivery"} className={activeWindow === "delivery" ? "active" : ""} onClick={() => setActiveWindow("delivery")}>ДОСТАВКА <b>{sortedDeliveryOrders.length}</b></button>
      </nav>
      <main {...gestures} className="lane-list">
        {(() => {
          const selected = (activeWindow === "delivery" ? sortedDeliveryOrders : [...sortedPickupOrders, ...sortedPickupReadyOrders]);
          const overdue = selected.filter(isOverduePickup);
          const current = selected.filter((order) => !isOverduePickup(order));
          const card = (order: Order) => <KitchenOrderCard key={order.id} order={order} seenIds={seenIds}
            busy={busy} etaBusy={etaBusy} onSeen={markSeen} onEstimateReady={estimateReady}
            onPrimary={isPickupReady(order) ? markPickupCollected : markReady} />;
          return <>
            {overdue.length > 0 && <section className="lane-list" aria-label="Просроченный самовывоз">
              <h2>Просроченный самовывоз · {overdue.length}</h2>
              {overdue.map(card)}
            </section>}
            {current.map(card)}
            {!selected.length && <div className="lane-empty">Нет заказов</div>}
          </>;
        })()}
      </main>
      {confirmDialog && <ConfirmDialog dialog={confirmDialog} onClose={closeConfirm} />}
    </div>
  );
}

function isOverduePickup(order: Order) {
  return order.fulfillment_type === "pickup" && Boolean(order.pickup_at) &&
    Date.parse(order.pickup_at || "") + 30 * 60_000 <= Date.now();
}

function ConfirmDialog({ dialog, onClose }: { dialog: ConfirmDialogState; onClose(confirmed: boolean): void }) {
  return (
    <div className="dialog-backdrop" role="presentation" onClick={() => onClose(false)}>
      <section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="confirm-title">{dialog.title}</h2>
        <div className="dialog-actions">
          <button type="button" onClick={() => onClose(false)}>Отмена</button>
          <button className="primary" type="button" onClick={() => onClose(true)}>{dialog.confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}

function KitchenOrderCard({
  order,
  seenIds,
  busy,
  etaBusy,
  onSeen,
  onPrimary,
  onEstimateReady,
}: {
  order: Order;
  seenIds: Set<string>;
  busy: string;
  etaBusy: string;
  onSeen(order: Order): void;
  onPrimary(order: Order): void;
  onEstimateReady(order: Order, minutes?: number, estimatedReadyAt?: string): void;
}) {
  const unread = !seenIds.has(seenKey(order));
  const addedAt = order.latest_addition?.created_at;
  const pickup = order.fulfillment_type === "pickup";
  const pickupReady = isPickupReady(order);
  return (
    <article className={`order-row${unread ? " is-new" : ""}${order.latest_addition ? " has-addition" : ""}${pickup ? ` is-pickup ${pickupUrgencyClass(order)}` : ""}`} onClick={() => onSeen(order)}>
      <OrderAvatar order={order} unread={unread} />
      <div className="order-main">
        <div className="order-top">
          <div className="order-title">
            <strong>Заказ #{order.public_number}</strong>
          </div>
          <div className="order-side">
            <span className={unread ? "new-badge" : "read-badge"}>{unread ? "Новый" : "Прочитано"}</span>
            <Menu order={order} />
          </div>
        </div>
        <ul className="items-compact" aria-label={`Блюда заказа #${order.public_number}`}>
          {order.items.map((item, index) => (
            <li className={item.addition_id ? "is-added-item" : ""} key={`${item.menu_item_id}-${index}`}>
              <b>{item.quantity}×</b>
              <span>
                {item.snapshot_title}
                {item.addition_id && <small>Добавлено{item.addition_created_at ? ` в ${timeHHMM(item.addition_created_at)}` : ""}</small>}
              </span>
            </li>
          ))}
        </ul>
        <div className="order-meta-line">
          <CustomerBadge order={order} />
          <i aria-hidden="true">·</i>
          <span>{pickup ? (order.pickup_location_code === "podbara" ? "САМОВЫВОЗ ПОДБАРА" : "САМОВЫВОЗ ТЕЛЕП") : order.menu_location_code === "telep" ? "Доставка · Телеп" : "Доставка"}</span>
          <i aria-hidden="true">·</i>
          <span>{compactPaymentText(order)} · {money(order.total_minor)}</span>
        </div>
        {isOverduePickup(order) && <p className="addition-note">{pickupReady ? "Ждёт выдачи" : "Ждёт готовности"}</p>}
        <KitchenTiming order={order} etaBusy={etaBusy} onEstimateReady={onEstimateReady} />
        {addedAt && <p className="addition-note">Дозаказ добавлен в {timeHHMM(addedAt)}</p>}
        {order.customer_comment && <p className="comment compact-comment"><AlertTriangle size={16} /> {order.customer_comment}</p>}
        <button
          className="primary compact-action"
          disabled={busy === order.id}
          onClick={(event) => {
            event.stopPropagation();
            void onPrimary(order);
          }}
        >
          <Check size={20} /> {pickupReady ? ((order.payment_method === "cash" || order.payment_method === "terminal") && order.payment_status !== "PAID" ? "ЗАБРАН И ОПЛАЧЕН" : "ЗАБРАН") : pickup ? "ГОТОВ К САМОВЫВОЗУ" : "ПЕРЕДАТЬ КУРЬЕРУ"}
        </button>
      </div>
    </article>
  );
}

function KitchenTiming({
  order,
  etaBusy,
  onEstimateReady,
}: {
  order: Order;
  etaBusy: string;
  onEstimateReady(order: Order, minutes?: number, estimatedReadyAt?: string): void;
}) {
  const pickup = order.fulfillment_type === "pickup";
  const target = pickup
    ? order.pickup_at
    : undefined;
  const scheduledTarget = !pickup && order.delivery_time_mode === "SCHEDULED"
    ? order.delivery_requested_at || order.delivery_target_at
    : undefined;
  const exactOptions = readyTimeOptions();
  const [timePickerOpen, setTimePickerOpen] = useState(false);

  return (
    <section className={`kitchen-timing${pickup ? " pickup" : ""}`} aria-label="Время заказа" onClick={(event) => event.stopPropagation()}>
      {pickup ? (
        <div className="kitchen-timing-summary">
          <div>
            <small>Поступил</small>
            <b>{timeHHMM(order.created_at)}</b>
            <span>{elapsedShort(order.created_at)}</span>
          </div>
          <div>
            <small>Заберут</small>
            <b>{target ? timeHHMM(target) : "Сейчас"}</b>
            {target && <span>{pickupCountdown(order)}</span>}
          </div>
        </div>
      ) : (
        <div className="delivery-time-status">
          <span>{scheduledTarget ? "Ко времени" : "Очередь"}</span>
          <strong>{scheduledTarget ? timeHHMM(scheduledTarget) : order.kitchen_queue_position ? `№${order.kitchen_queue_position}` : "Новая"}</strong>
        </div>
      )}
      {!pickup && (
        <div className="kitchen-timing-actions" aria-label="Указать время готовности">
          <div className="kitchen-time-question">
            <strong>Когда будет готов?</strong>
            <span>{order.estimated_ready_at ? `Примерно к ${timeHHMM(order.estimated_ready_at)}` : "Время пока не указано"}</span>
          </div>
          <div className="kitchen-time-buttons">
            <button
              type="button"
              disabled={Boolean(etaBusy)}
              aria-expanded={timePickerOpen}
              onClick={() => setTimePickerOpen(true)}
            >
              <Clock3 size={16} />
              <span><strong>{order.estimated_ready_at ? "Изменить время" : "Назначить время"}</strong><small>{order.estimated_ready_at ? `сейчас ${timeHHMM(order.estimated_ready_at)}` : "когда будет готов"}</small></span>
              <ChevronDown size={16} />
            </button>
          </div>
          {timePickerOpen && createPortal(
            <div className="ready-time-backdrop" onClick={() => setTimePickerOpen(false)}>
              <section className="ready-time-sheet" role="dialog" aria-modal="true" aria-label="Выбор времени готовности" onClick={(event) => event.stopPropagation()}>
                <header>
                  <div>
                    <small>{scheduledTarget ? `Доставка к ${timeHHMM(scheduledTarget)}` : order.kitchen_queue_position ? `Заказ №${order.kitchen_queue_position} в очереди` : `Заказ #${order.public_number}`}</small>
                    <strong>К какому времени будет готов?</strong>
                  </div>
                  <button type="button" onClick={() => setTimePickerOpen(false)} aria-label="Закрыть">×</button>
                </header>
                <div className="ready-time-list" role="listbox" aria-label="Время готовности">
                  {exactOptions.map((option) => {
                    const selected = sameReadyTime(order.estimated_ready_at, option.at);
                    return (
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={selected ? "active" : ""}
                        key={option.at}
                        onClick={() => {
                          setTimePickerOpen(false);
                          onEstimateReady(order, undefined, option.at);
                        }}
                      >
                        <span>{option.label}</span>
                        {selected && <Check size={17} />}
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>,
            document.body,
          )}
        </div>
      )}
    </section>
  );
}

function isPickupReady(order: Order): boolean {
  return order.fulfillment_type === "pickup" && order.fulfillment_status === "READY_FOR_PICKUP";
}

function pickupTimestamp(order: Order): number { return new Date(order.pickup_at || order.created_at).getTime(); }
function pickupCookTimestamp(order: Order): number { return new Date(order.pickup_cook_at || order.pickup_at || order.created_at).getTime(); }

function pickupCountdown(order: Order): string {
  if (isPickupReady(order)) return "Заказ готов";
  const minutes = Math.ceil((pickupTimestamp(order) - Date.now()) / 60000);
  if (minutes <= 0) return "Сейчас";
  return `Через ${minutes} мин`;
}

function pickupUrgencyClass(order: Order): string {
  if (isPickupReady(order)) return "pickup-ready";
  const minutes = (pickupTimestamp(order) - Date.now()) / 60000;
  if (minutes <= 15) return "pickup-now";
  if (minutes <= 30) return "pickup-soon";
  return "";
}

function readyTimeOptions(): Array<{ at: string; label: string }> {
  const first = new Date();
  first.setMinutes(Math.floor(first.getMinutes() / 5) * 5 + 5, 0, 0);
  return Array.from({ length: 36 }, (_, index) => {
    const target = new Date(first.getTime() + index * 5 * 60000);
    return { at: target.toISOString(), label: timeHHMM(target.toISOString()) };
  });
}

function sameReadyTime(current: string | undefined, candidate: string): boolean {
  return Boolean(current) && Math.abs(new Date(current!).getTime() - new Date(candidate).getTime()) < 60000;
}

function OrderAvatar({ order, unread }: { order: Order; unread: boolean }) {
  return (
    <span className="order-avatar" aria-hidden="true">
      {order.client_photo_url ? <img src={order.client_photo_url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : <span>{clientInitials(order)}</span>}
      {unread && <i />}
    </span>
  );
}

function CustomerBadge({ order }: { order: Order }) {
  const href = telegramUserLink(order);
  const content = <b>{clientLabel(order)}</b>;
  if (!href) return <div className="customer-badge" title={clientLabel(order)}>{content}</div>;
  return (
    <a
      className="customer-badge is-link"
      href={href}
      target="_blank"
      rel="noreferrer"
      title={`Открыть ЛС ${clientLabel(order)}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (openTelegramLink(href)) event.preventDefault();
      }}
    >
      {content}
    </a>
  );
}

function compactPaymentText(order: Order): string {
  if (order.payment_method === "terminal") return "Картой · терминал";
  if (order.payment_method === "cash") return "Наличные";
  if (order.payment_method === "card") return "Карта";
  if (order.payment_method === "crypto") return "Crypto";
  return "Оплачено";
}

function OwnerRoleSwitch({ activeRole }: { activeRole: Role }) {
  return (
    <div className="role-switch" aria-label="Переключение роли owner">
      {roleLinks(activeRole).map((link) => (
        <a key={link.role} className={link.active ? "active" : ""} href={link.href}>
          {link.label}
        </a>
      ))}
    </div>
  );
}

function Menu({ order }: { order: Order }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu">
      <button
        className="icon row-icon"
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open);
        }}
        aria-label="Ещё"
      >
        <MoreVertical size={20} />
      </button>
      {open && (
        <div className="popover" onClick={(event) => event.stopPropagation()}>
          <a href={problemLink(order)} target="_blank" rel="noreferrer">Сообщить о проблеме</a>
          <span>Сумма: {money(order.total_minor)}</span>
        </div>
      )}
    </div>
  );
}

function secondsAgo(value: Date) {
  return Math.max(0, Math.floor((Date.now() - value.getTime()) / 1000));
}

function LastUpdatedText({ valueRef, empty, prefix }: { valueRef: RefObject<Date | null>; empty: string; prefix: string }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const value = valueRef.current;
  return <>{value ? `${prefix} ${secondsAgo(value)} сек назад` : empty}</>;
}

function seenKey(order: Order): string {
  const addition = order.latest_addition?.id || "base";
  return `${order.id}:${order.version}:${addition}`;
}

function timeHHMM(value: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function elapsedShort(value: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 1) return "сейчас";
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} ч ${rest} мин назад` : `${hours} ч назад`;
}

function loadSeenOrderIds(key: string): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(value)) return new Set(value.filter((item): item is string => typeof item === "string"));
  } catch {
    // Local read markers are nice-to-have only.
  }
  return new Set();
}

function saveSeenOrderIds(key: string, value: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...value].slice(-200)));
  } catch {
    // Local read markers are nice-to-have only.
  }
}

function clientInitials(order: Order): string {
  const source = (order.client_first_name || order.client_username || "TG").trim();
  return source.slice(0, 2).toUpperCase();
}

function staffActionErrorText(err: unknown): string {
  const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "";
  if (code === "ORDER_STATUS_CONFLICT") return "Заказ уже изменился. Экран обновлён, проверьте актуальный статус.";
  if (code === "IDEMPOTENCY_CONFLICT") return "Действие уже отправляется. Подождите и обновите экран.";
  if (code === "RATE_LIMITED") return "Слишком много запросов. Подождите минуту и попробуйте ещё раз.";
  if (code === "FORBIDDEN" || code === "AUTH_INVALID") return "Сессия устарела или нет доступа. Откройте Mini App заново из Telegram.";
  return "Действие не выполнено. Экран обновлён, попробуйте ещё раз.";
}

async function requestWakeLock() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<unknown> } };
    await nav.wakeLock?.request("screen");
  } catch {
    // Wake Lock is best-effort. The UI should stay simple for staff.
  }
}

async function unlockNotificationSound() {
  const ctx = getNotificationAudioContext();
  if (!ctx) return;

  try {
    void loadNotificationAudioBuffer(ctx).catch(() => undefined);
    if (ctx.state === "suspended") await ctx.resume();
    if (ctx.state !== "running") return;
    playSilentUnlockTone(ctx);
    if (pendingNotificationSound) {
      pendingNotificationSound = false;
      window.setTimeout(() => playBeep(), 60);
    }
  } catch {
    // Browser/WebView will allow audio after a real user gesture.
  }
}

function playBeep() {
  const ctx = getNotificationAudioContext();
  if (!ctx) return;

  if (ctx.state === "suspended") {
    void ctx.resume().then(() => {
      if (ctx.state === "running") {
        void playNotificationSound(ctx);
      } else {
        pendingNotificationSound = true;
      }
    }).catch(() => {
      pendingNotificationSound = true;
    });
    return;
  }

  if (ctx.state !== "running") {
    pendingNotificationSound = true;
    return;
  }

  void playNotificationSound(ctx);
}

function getNotificationAudioContext() {
  if (notificationAudioContext && notificationAudioContext.state !== "closed") return notificationAudioContext;

  const AudioContextClass = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return null;
  notificationAudioContext = new AudioContextClass();
  return notificationAudioContext;
}

function playSilentUnlockTone(ctx: AudioContext) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const now = ctx.currentTime;
  gain.gain.setValueAtTime(0.00001, now);
  osc.frequency.setValueAtTime(440, now);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.03);
}

async function loadNotificationAudioBuffer(ctx: AudioContext): Promise<AudioBuffer> {
  if (notificationAudioBuffer) return notificationAudioBuffer;
  if (notificationAudioBufferPromise) return notificationAudioBufferPromise;

  notificationAudioBufferPromise = fetch(notificationSoundUrl, { cache: "force-cache" })
    .then((response) => {
      if (!response.ok) throw new Error(`Notification sound unavailable: ${response.status}`);
      return response.arrayBuffer();
    })
    .then((data) => ctx.decodeAudioData(data))
    .then((buffer) => {
      notificationAudioBuffer = buffer;
      return buffer;
    })
    .catch((error) => {
      notificationAudioBufferPromise = null;
      throw error;
    });

  return notificationAudioBufferPromise;
}

async function playNotificationSound(ctx: AudioContext) {
  let buffer: AudioBuffer;
  try {
    buffer = await loadNotificationAudioBuffer(ctx);
  } catch {
    pendingNotificationSound = true;
    return;
  }

  const now = ctx.currentTime;
  if (now < notificationSoundPlayingUntil) return;

  const repeatGap = 0.16;
  const repeatCount = 3;
  const totalDuration = buffer.duration * repeatCount + repeatGap * (repeatCount - 1);
  notificationSoundPlayingUntil = now + totalDuration;
  pendingNotificationSound = false;

  for (let repeat = 0; repeat < repeatCount; repeat += 1) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.addEventListener("ended", () => source.disconnect(), { once: true });
    source.start(now + repeat * (buffer.duration + repeatGap));
  }
}
