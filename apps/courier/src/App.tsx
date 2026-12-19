import { laneSwipe } from "@tk-delivery/staff-core";
import type { CourierContact, Order, Role } from "@tk-delivery/api-client/generated";
import { createSingleFlightAuthRetry } from "@tk-delivery/api-client/auth-retry";
import { installPerformanceBeacon } from "@tk-delivery/api-client/performance";
import { isOwnerTelegramId, roleLinks } from "@tk-delivery/api-client/role-switch";
import { clientLabel, courierEtaLink, courierTimeText, createStaffApi, isAuthError, mapLink, money, openTelegramLink, paymentText, problemLink, sameOrderSnapshot, startVisiblePolling, telegramUserLink } from "@tk-delivery/staff-core";
import { AlertTriangle, Check, Copy, MapPin, MoreVertical, Phone, RefreshCw, RotateCcw, WifiOff } from "lucide-react";
import type { RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

const api = createStaffApi("COURIER");
const devSandbox = import.meta.env.VITE_DEV_SANDBOX === "true";
const courierSeenOrdersKey = "tk-courier-seen-orders-v1";
type ContactAction = "profile" | "request";
type ContactClient = (order: Order, action: ContactAction) => Promise<CourierContact>;
type CourierLane = "now" | "later";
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
  const gestures = useRef(laneSwipe((next) => setActiveLane(next ? "now" : "later"))).current;
  const [etaBusy, setEtaBusy] = useState("");
  const [activeLane, setActiveLane] = useState<CourierLane>("later");
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const seenIdsRef = useRef(loadSeenOrderIds(courierSeenOrdersKey));
  const [seenIds, setSeenIds] = useState<Set<string>>(() => new Set(seenIdsRef.current));
  const authRetry = useMemo(() => createSingleFlightAuthRetry({
    authenticate,
    isAuthError,
  }), []);

  const sortedOrders = useMemo(() => [...orders].sort((a, b) => new Date(a.ready_at || a.created_at).getTime() - new Date(b.ready_at || b.created_at).getTime()), [orders]);
  const nowOrders = useMemo(() => sortedOrders.filter((order) => Boolean(order.courier_started_at)), [sortedOrders]);
  const laterOrders = useMemo(() => sortedOrders.filter((order) => !order.courier_started_at), [sortedOrders]);

  useEffect(() => installPerformanceBeacon("courier", () => "orders"), []);

  function markSeen(orderId: string) {
    if (seenIdsRef.current.has(orderId)) return;
    const next = new Set(seenIdsRef.current);
    next.add(orderId);
    seenIdsRef.current = next;
    setSeenIds(next);
    saveSeenOrderIds(courierSeenOrdersKey, next);
  }

  function applySession(session: Awaited<ReturnType<typeof api.authenticate>>) {
    setToken(session.token);
    setTelegramUserId(session.telegram_user_id);
    setOffline(false);
    return session.token;
  }

  async function authenticate() {
    return applySession(await api.authenticate("COURIER"));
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
      const response = await withAuth((currentToken) => api.listCourierOrders(currentToken, signal), authToken);
      if (signal?.aborted || request !== revision.current) return;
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
    api.bootstrap("COURIER").then((response) => {
      if (stopped) return;
      applySession(response.session);
      setOrders(response.orders);
      if (response.orders.some((order) => order.courier_started_at)) setActiveLane("now");
      lastUpdatedRef.current = new Date();
    }).catch(() => { if (!stopped) setOffline(true); });
    return () => {
      stopped = true;
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    return startVisiblePolling((signal) => refresh(signal), 5000);
  }, [token]);

  async function markDelivered(order: Order) {
    const terminal = order.payment_method === "terminal";
    const collect = terminal || (order.payment_method === "cash" && order.payment_status !== "PAID");
    if (actionLock.current) return;
    actionLock.current = true;
    const confirmed = await askConfirm({
      title: collect ? `Заказ #${order.public_number} · ${money(order.total_minor)}\n${terminal ? "Терминал подтвердил оплату?" : "Наличные получены?"}` : `Заказ #${order.public_number} доставлен?`,
      confirmLabel: collect ? "Доставлено и оплачено" : "Доставлено",
    });
    if (!confirmed) { actionLock.current = false; return; }
    markSeen(order.id);
    setBusy(order.id);
    setActionError("");
    try {
      await withAuth((authToken) => api.markDelivered(authToken, order.id, `delivered-${order.id}-${order.version}`, order.version, terminal));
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

  const contactClient: ContactClient = (order, action) =>
    withAuth((authToken) => api.contactClient(authToken, order.id, action));

  async function sendETA(order: Order, minutes: number) {
    if (etaBusy || actionLock.current) return;
    markSeen(order.id);
    const telegramLink = courierEtaLink(order, minutes);
    if (telegramLink) {
      openTelegramLink(telegramLink);
      return;
    }

    const key = `${order.id}:${minutes}`;
    setEtaBusy(key);
    setActionError("");
    try {
      await withAuth((authToken) => api.sendCourierETA(authToken, order.id, minutes));
    } catch (err) {
      setActionError(staffActionErrorText(err));
      await refresh();
    } finally {
      setEtaBusy("");
    }
  }

  async function startDelivery(order: Order) {
    if (order.courier_started_at || actionLock.current) return false;
    actionLock.current = true;
    markSeen(order.id);
    setBusy(order.id);
    setActionError("");
    try {
      const updated = await withAuth((authToken) => api.startCourierDelivery(authToken, order.id, `courier-start-${order.id}-${order.version}`, order.version));
      ++revision.current;
      setOrders((current) => current.map((entry) => entry.id === updated.id ? updated : entry));
      setActiveLane("now");
      return true;
    } catch (err) {
      setActionError(staffActionErrorText(err));
      await refresh();
      return false;
    } finally {
      actionLock.current = false;
      setBusy("");
    }
  }

  async function resetDelivery(order: Order) {
    if (!order.courier_started_at || actionLock.current) return;
    actionLock.current = true;
    setBusy(order.id);
    setActionError("");
    try {
      const updated = await withAuth((authToken) => api.resetCourierDelivery(authToken, order.id, `courier-reset-${order.id}-${order.version}`, order.version));
      ++revision.current;
      setOrders((current) => current.map((entry) => entry.id === updated.id ? updated : entry));
      setActiveLane("later");
    } catch (err) {
      setActionError(staffActionErrorText(err));
      await refresh();
    } finally {
      actionLock.current = false;
      setBusy("");
    }
  }

  if (offline && !token && api.mode === "real" && import.meta.env.VITE_APP_ENV === "production" && !window.Telegram?.WebApp?.initData) {
    return (
      <main className="app">
        <header className="header"><h1>Курьер{devSandbox && " DEV"}</h1></header>
        <section className="courier-auth">
          <h2>Откройте раздел через Telegram</h2>
          <p>{devSandbox
            ? "Отправьте боту Tako Lako команду /dev и выберите «Курьер» в тестовом приложении."
            : "Войдите в Telegram с рабочего аккаунта и откройте раздел «Курьер» в Tako Lako."}</p>
          <button type="button" onClick={() => window.location.reload()}>Повторить вход</button>
        </section>
      </main>
    );
  }

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>Курьер{devSandbox && <span className="dev-environment-badge">DEV</span>}</h1>
          <p>{sortedOrders.length} в доставке · <LastUpdatedText valueRef={lastUpdatedRef} empty="ожидание" prefix="обновлено" /></p>
        </div>
        <button className="icon" onClick={() => void refresh()} aria-label="Обновить"><RefreshCw size={20} /></button>
      </header>
      {offline && <div className="status bad"><WifiOff size={18} /><span>Нет связи с сервером</span></div>}
      {actionError && <div className="status bad"><AlertTriangle size={18} /><span>{actionError}</span></div>}
      {isOwnerTelegramId(telegramUserId) && <OwnerRoleSwitch activeRole="COURIER" />}
      <nav className="courier-lane-tabs" aria-label="Очередь доставок">
        <button className={activeLane === "later" ? "active" : ""} onClick={() => setActiveLane("later")}>
          <span>Отвезти</span><b>{laterOrders.length}</b>
        </button>
        <button className={activeLane === "now" ? "active" : ""} onClick={() => setActiveLane("now")}>
          <span>Везу сейчас</span><b>{nowOrders.length}</b>
        </button>
      </nav>
      <main {...gestures} className={`courier-board active-${activeLane}`}>
        <CourierLaneColumn
          lane="later"
          title="Отвезти"
          orders={laterOrders}
          seenIds={seenIds}
          busy={busy}
          etaBusy={etaBusy}
          onSeen={markSeen}
          onDelivered={markDelivered}
          onContact={contactClient}
          onETA={sendETA}
          onStart={startDelivery}
        />
        <CourierLaneColumn
          lane="now"
          title="Везу сейчас"
          orders={nowOrders}
          seenIds={seenIds}
          busy={busy}
          etaBusy={etaBusy}
          onSeen={markSeen}
          onDelivered={markDelivered}
          onContact={contactClient}
          onETA={sendETA}
          onReset={resetDelivery}
        />
      </main>
      {confirmDialog && <ConfirmDialog dialog={confirmDialog} onClose={closeConfirm} />}
    </div>
  );
}

type CourierLaneColumnProps = {
  lane: CourierLane;
  title: string;
  orders: Order[];
  seenIds: Set<string>;
  busy: string;
  etaBusy: string;
  onSeen(orderId: string): void;
  onDelivered(order: Order): void;
  onContact: ContactClient;
  onETA(order: Order, minutes: number): void;
  onStart?(order: Order): Promise<boolean>;
  onReset?(order: Order): void;
};

function CourierLaneColumn({ lane, title, orders, seenIds, busy, etaBusy, onSeen, onDelivered, onContact, onETA, onStart, onReset }: CourierLaneColumnProps) {
  return (
    <section className={`courier-lane lane-${lane}`} aria-label={title}>
      <div className="lane-title"><h2>{title}</h2><span>{orders.length}</span></div>
      <div className="lane-list">
        {orders.length === 0 ? <div className="empty">{lane === "now" ? "Сейчас ничего не везёте" : "Следующих доставок нет"}</div> : orders.map((order) => {
          return (
            <CourierOrderCard
              key={order.id}
              order={order}
              unread={!seenIds.has(order.id)}
              busy={busy === order.id}
              etaBusy={etaBusy}
              onSeen={onSeen}
              onDelivered={onDelivered}
              onStart={onStart}
              onContact={onContact}
              onETA={onETA}
              onReset={onReset}
            />
          );
        })}
      </div>
    </section>
  );
}

function CourierOrderCard({ order, unread, busy, etaBusy, onSeen, onDelivered, onStart, onContact, onETA, onReset }: { order: Order; unread: boolean; busy: boolean; etaBusy: string; onSeen(orderId: string): void; onDelivered(order: Order): void; onStart?(order: Order): Promise<boolean>; onContact: ContactClient; onETA(order: Order, minutes: number): void; onReset?(order: Order): void }) {
  return (
    <article className={`order-row${unread ? " is-new" : ""}${order.courier_started_at ? " is-driving" : ""}`} onClick={() => onSeen(order.id)}>
      <OrderAvatar order={order} unread={unread} />
      <div className="order-main">
        <div className="order-top">
          <div className="order-title"><strong>Заказ #{order.public_number}</strong><span>{courierTimeText(order)}</span></div>
          <div className="order-side">
            {order.courier_started_at ? <span className="driving-badge">Везу</span> : <span className={unread ? "new-badge" : "read-badge"}>{unread ? "Новый" : "Прочитано"}</span>}
            <Menu order={order} busy={busy} onReset={onReset} />
          </div>
        </div>
        <div className="payment-chip" data-method={order.payment_method}>{paymentText(order)}</div>
        <div className="order-meta-line"><CustomerBadge order={order} /></div>
        {!telegramUserLink(order) && <ClientContact order={order} onContact={onContact} />}
        {(order.delivery_requested_at || order.estimated_ready_at) && <div className="delivery-timing-compact">{order.delivery_requested_at && <span>Клиент просил к ~{new Date(order.delivery_requested_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</span>}{order.estimated_ready_at && <span>Кухня ожидала ~{new Date(order.estimated_ready_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</span>}</div>}
        <div className="address-compact"><MapPin size={18} /><span><strong>Забрать</strong> · {order.menu_location_code === "delivery" ? "Кухня доставки" : order.menu_location_code === "podbara" ? "Подбара" : "Телеп"}{order.dispatch_address && ` · ${order.dispatch_address}`}</span></div>
        <div className="address-compact"><MapPin size={18} /><span><strong>Отвезти</strong> · {order.address || "Адрес не указан"}</span></div>
        {order.phone ? <a className="phone-compact" href={`tel:${order.phone}`} onClick={(event) => event.stopPropagation()}><Phone size={18} /><span>{order.phone}</span></a> : null}
        <ul className="items-compact" aria-label={`Состав заказа #${order.public_number}`}>
          {order.items.map((item, index) => <li key={`${item.menu_item_id}-${index}`}><b>{item.quantity}×</b><span>{item.snapshot_title}</span></li>)}
        </ul>
        <div className="courier-footer">
          <button className="primary compact-action" disabled={busy} onClick={(event) => {
            event.stopPropagation();
            if (order.courier_started_at) void onDelivered(order);
            else void onStart?.(order);
          }}><Check size={20} />{order.courier_started_at ? "ДОСТАВЛЕНО" : "ВЕЗУ"}</button>
        </div>
        <div className="eta compact-eta" onClick={(event) => event.stopPropagation()}>
          <span>Буду через</span>
          <div>{[5, 10, 15, 20].map((minutes) => <button key={minutes} disabled={!!etaBusy || busy} title={courierEtaLink(order, minutes) ? "Открыть ЛС с готовым сообщением" : "Отправить время через бота"} onClick={() => void onETA(order, minutes)}>{minutes} мин</button>)}</div>
        </div>
      </div>
    </article>
  );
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

function OrderAvatar({ order, unread }: { order: Order; unread: boolean }) {
  return (
    <span className="order-avatar" aria-hidden="true">
      {order.client_photo_url ? <img src={order.client_photo_url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : <span>{clientInitials(order)}</span>}
      <small>#{order.public_number}</small>
      {unread && <i />}
    </span>
  );
}

function ClientContact({ order, onContact }: { order: Order; onContact: ContactClient }) {
  const [result, setResult] = useState<CourierContact>();
  const [pending, setPending] = useState<ContactAction>();
  const [error, setError] = useState("");
  const sending = useRef(false);

  async function contact(action: ContactAction) {
    if (sending.current) return;
    sending.current = true;
    setPending(action);
    setError("");
    try {
      const reply = await onContact(order, action);
      if (reply.status === "failed" && action === "request") {
        setError("Бот не смог написать клиенту. Если есть номер телефона, позвоните ему.");
      } else {
        setResult(reply);
      }
    } catch (err) {
      setError((err as { code?: string })?.code === "RATE_LIMITED"
        ? "Повторить можно через минуту. Проверьте сообщения бота."
        : "Не удалось проверить отправку. Проверьте связь и статус заказа.");
    } finally {
      sending.current = false;
      setPending(undefined);
    }
  }

  const hint = result && {
    sent: "В чате с ботом нажмите «Открыть профиль клиента», затем «Написать».",
    unavailable: "Telegram не дал открыть профиль. Попросите клиента написать первым.",
    requested: "Бот попросил клиента написать вам в Telegram.",
    username_requested: "Бот попросил клиента задать @username и снова открыть приложение.",
    preview: "Тестовый заказ. Сообщения не отправляются.",
    failed: "Откройте бота и нажмите «Запустить», если есть такая кнопка. Через минуту запросите профиль ещё раз.",
  }[result.status];
  const done = result && ["requested", "username_requested", "preview"].includes(result.status);
  return (
    <div className="client-contact" onPointerDown={event => event.stopPropagation()}>
      <div role="status">{pending ? "Отправляем…" : error || hint}</div>
      {result?.bot_url && <button type="button" onClick={() => openTelegramLink(result.bot_url!)}>Открыть бота</button>}
      {(!result || result.status === "failed") &&
        <button type="button" disabled={!!pending} onClick={() => void contact("profile")}>
          {result ? "Запросить профиль ещё раз" : "Получить профиль в боте"}
        </button>}
      {!done && <button type="button" disabled={!!pending} onClick={() => void contact("request")}>Попросить клиента написать</button>}
    </div>
  );
}

function CustomerBadge({ order }: { order: Order }) {
  const href = telegramUserLink(order);
  const content = (
    <>
      <span className="customer-avatar">
        <span>{clientInitials(order)}</span>
        {order.client_photo_url && <img src={order.client_photo_url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />}
      </span>
      <b>{clientLabel(order)}</b>
    </>
  );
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
        event.preventDefault();
        event.stopPropagation();
        openTelegramLink(href);
      }}
    >
      {content}
    </a>
  );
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

function Menu({ order, busy, onReset }: { order: Order; busy: boolean; onReset?(order: Order): void }) {
  const [open, setOpen] = useState(false);
  const phone = order.phone?.trim();
  const address = order.address?.trim();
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
          {phone ? <a href={`tel:${phone}`}>Позвонить</a> : <span>Телефон не указан</span>}
          {address ? (
            <>
              <button type="button" onClick={() => void navigator.clipboard?.writeText(address)}><Copy size={16} /> Скопировать адрес</button>
              <a href={mapLink(address)} target="_blank" rel="noreferrer">Открыть карту</a>
            </>
          ) : (
            <span>Адрес не указан</span>
          )}
          <a href={problemLink(order)} target="_blank" rel="noreferrer">Проблема с доставкой</a>
          {order.courier_started_at && onReset && <button type="button" disabled={busy} onClick={() => { setOpen(false); void onReset(order); }}><RotateCcw size={16} /> Вернуть в «Отвезти»</button>}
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

function staffActionErrorText(err: unknown): string {
  const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "";
  if (code === "ORDER_STATUS_CONFLICT") return "Заказ уже изменился. Экран обновлён, проверьте актуальный статус.";
  if (code === "IDEMPOTENCY_CONFLICT") return "Действие уже отправляется. Подождите и обновите экран.";
  if (code === "RATE_LIMITED") return "Слишком много запросов. Подождите минуту и попробуйте ещё раз.";
  if (code === "FORBIDDEN" || code === "AUTH_INVALID") return "Сессия устарела или нет доступа. Откройте Mini App заново из Telegram.";
  return "Действие не выполнено. Экран обновлён, попробуйте ещё раз.";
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
