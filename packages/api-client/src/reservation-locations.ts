import type { ReservationLocation, ScheduleDay } from "./generated";

const demoKey = "tk-demo-reservation-locations-v1";
const demoPickupKey = "tk-demo-pickup-locations-v1";
const demoPodbaraScheduleKey = "tk-demo-podbara-schedule-v1";

export function loadDemoPodbaraSchedule(): ScheduleDay[] {
  try {
    const saved = JSON.parse(localStorage.getItem(demoPodbaraScheduleKey) || "null");
    if (Array.isArray(saved) && saved.length === 7) return saved;
  } catch {
    // Fall back to the demo's weekly hours.
  }
  return Array.from({ length: 7 }, (_, day_of_week) => ({
    day_of_week, closed: false, open_time: "10:00", order_cutoff_time: "22:00", close_time: "22:00", version: 1,
  }));
}

export function saveDemoPodbaraSchedule(schedule: ScheduleDay[]) {
  localStorage.setItem(demoPodbaraScheduleKey, JSON.stringify(schedule));
}

export function isComboCategory(id: string): boolean {
  return id === "66666666-6666-6666-6666-666666666001" || id === "66666666-6666-6666-6666-666666666002";
}

export function reservationLocationName(code: string, locale: string, name?: string): string {
  if (code === "telep" && (!name || name === "Telep")) return locale === "ru" ? "Телеп" : "Telep";
  if (code === "podbara" && (!name || name === "Podbara")) return locale === "ru" ? "Подбара" : "Podbara";
  return name || code;
}

export function demoReservationLocations(): ReservationLocation[] {
  let saved: Record<string, boolean> = {};
  let pickup: Record<string, boolean> = {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(demoKey) || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed as Record<string, boolean>;
    const parsedPickup: unknown = JSON.parse(localStorage.getItem(demoPickupKey) || "{}");
    if (parsedPickup && typeof parsedPickup === "object" && !Array.isArray(parsedPickup)) pickup = parsedPickup as Record<string, boolean>;
  } catch {
    // A malformed demo value must not prevent the booking screen from opening.
  }
  return [
    { code: "telep", name: "Telep", address: "Koste Abraševića 49", max_guests: 5, booking_mode: "tables", is_open: saved.telep !== false, pickup_open: pickup.telep !== false, seat_capacity: 0, slot_step_minutes: 15, duration_minutes: 120, advance_days: 7, version: 1 },
    { code: "podbara", name: "Podbara", address: "Temerinska 44", max_guests: 21, booking_mode: "seats", is_open: saved.podbara !== false, pickup_open: pickup.podbara !== false, seat_capacity: 21, slot_step_minutes: 15, duration_minutes: 120, advance_days: 7, version: 1 },
  ];
}

export function setDemoPickupLocation(code: string, isOpen: boolean): ReservationLocation {
  const locations = demoReservationLocations();
  const location = locations.find((item) => item.code === code);
  if (!location) throw new Error("INVALID_INPUT");
  location.pickup_open = isOpen;
  localStorage.setItem(demoPickupKey, JSON.stringify(Object.fromEntries(locations.map((item) => [item.code, item.pickup_open]))));
  return location;
}

export function setDemoReservationLocation(code: string, isOpen: boolean): ReservationLocation {
  const locations = demoReservationLocations();
  const location = locations.find((item) => item.code === code);
  if (!location) throw new Error("INVALID_INPUT");
  location.is_open = isOpen;
  localStorage.setItem(demoKey, JSON.stringify(Object.fromEntries(locations.map((item) => [item.code, item.is_open]))));
  return location;
}
