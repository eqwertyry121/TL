import type { ReservationAvailability } from "@tk-delivery/api-client/generated";

type Days = ReservationAvailability["days"];

// The first free date is only a default for a new booking. A refresh may
// remove times (or even the date itself) without changing the guest's day.
export function bookingDate(current: string, days: Days) {
  return current || days.find(day => day.minutes.length)?.date || "";
}

export function bookingDays(days: Days, date: string) {
  const visible = days.filter(day => day.minutes.length || day.date === date);
  if (date && !visible.some(day => day.date === date)) {
    visible.push({ date, hours: [], minutes: [] });
    visible.sort((a, b) => a.date.localeCompare(b.date));
  }
  return visible;
}
