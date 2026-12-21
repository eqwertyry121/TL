import type { Locale } from "./types";

type Key =
  | "closed"
  | "checkoutClosed"
  | "dayOffMessage"
  | "menu"
  | "cart"
  | "checkout"
  | "orders"
  | "support"
	| "booking"
  | "terms"
  | "acceptTerms"
  | "termsRequired"
  | "add"
  | "emptyCart"
  | "street"
  | "houseNumber"
  | "entrance"
  | "comment"
  | "cash"
  | "accepted"
  | "delivery"
  | "delivered"
  | "cancelled"
  | "retry"
  | "total"
  | "subtotal";

const dict: Record<Locale, Record<Key, string>> = {
  ru: {
    closed: "ВЫХОДНОЙ",
    checkoutClosed: "Приём заказов временно закрыт",
    dayOffMessage: "Сегодня заказы не принимаем.",
    menu: "Меню",
    cart: "Корзина",
    checkout: "Оформление",
    orders: "История",
    support: "Поддержка",
    booking: "Бронь стола",
    terms: "условия продажи и доставки",
    acceptTerms: "Я прочитал(а) и принимаю",
    termsRequired: "Примите условия продажи и доставки",
    add: "Добавить",
    emptyCart: "Корзина пуста",
    street: "Улица",
    houseNumber: "Дом",
    entrance: "Подъезд",
    comment: "Комментарий к заказу",
    cash: "Наличными",
    accepted: "Заказ принят, готовится",
    delivery: "Заказ в доставке",
    delivered: "Заказ доставлен",
    cancelled: "Заказ отменён",
    retry: "Повторить",
    total: "Итого",
    subtotal: "Блюда",
  },
  sr: {
    closed: "ZATVORENO",
    checkoutClosed: "Porudžbine trenutno nisu dostupne",
    dayOffMessage: "Danas ne primamo porudžbine.",
    menu: "Meni",
    cart: "Korpa",
    checkout: "Plaćanje",
    orders: "Istorija",
    support: "Podrška",
    booking: "Rezervacija",
    terms: "uslove prodaje i dostave",
    acceptTerms: "Pročitao/la sam i prihvatam",
    termsRequired: "Prihvatite uslove prodaje i dostave",
    add: "Dodaj",
    emptyCart: "Korpa je prazna",
    street: "Ulica",
    houseNumber: "Broj",
    entrance: "Ulaz",
    comment: "Komentar uz porudžbinu",
    cash: "Gotovina",
    accepted: "Porudžbina je prihvaćena i priprema se",
    delivery: "Porudžbina je na dostavi",
    delivered: "Porudžbina je dostavljena",
    cancelled: "Porudžbina je otkazana",
    retry: "Pokušaj ponovo",
    total: "Ukupno",
    subtotal: "Jela",
  },
  en: {
    closed: "CLOSED",
    checkoutClosed: "Orders are not accepted now",
    dayOffMessage: "We are not taking orders today.",
    menu: "Menu",
    cart: "Cart",
    checkout: "Checkout",
    orders: "History",
    support: "Support",
    booking: "Book a table",
    terms: "terms of sale and delivery",
    acceptTerms: "I have read and accept the",
    termsRequired: "Accept the terms of sale and delivery",
    add: "Add",
    emptyCart: "Cart is empty",
    street: "Street",
    houseNumber: "No.",
    entrance: "Entrance",
    comment: "Order comment",
    cash: "Cash",
    accepted: "Order accepted, preparing",
    delivery: "Order is out for delivery",
    delivered: "Order delivered",
    cancelled: "Order cancelled",
    retry: "Retry",
    total: "Total",
    subtotal: "Items",
  },
};

export function t(locale: Locale, key: Key): string {
  return dict[locale][key] || dict.ru[key];
}

export function telegramLocale(value?: string): Locale {
  if (value?.startsWith("sr")) return "sr";
  if (value?.startsWith("en")) return "en";
  return "ru";
}
