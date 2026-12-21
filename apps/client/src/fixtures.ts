import type { Category, MenuItem, OrderSummary, Runtime } from "@tk-delivery/api-client/generated";

import adjarian from "./assets/adzarski-takolako.jpg";

export const demoRuntime: Runtime = {
  server_time: new Date().toISOString(),
  timezone: "Europe/Belgrade",
  accepting_orders: true,
  reason: "open",
  order_open_time: "10:00",
  order_cutoff_time: "21:00",
  day_off_banner: "ВЫХОДНОЙ",
  flat_delivery_fee_minor: 0,
  delivery_minimum_order_minor: 0,
  delivery_enabled: false,
  currency: "RSD",
  enabled_payments: ["cash"],
  supported_locales: ["ru", "sr", "en"],
  support_text: "@Tako_Lako_N",
  terms_url: "",
  cash_location_required: true,
  cash_location_radius_meters: 12000,
  pickup_enabled: true,
  pickup_address: "Temerinska 44",
  pickup_map_url: "https://maps.google.com/?q=Temerinska+44+Novi+Sad",
  pickup_min_lead_minutes: 40,
  pickup_slot_minutes: 15,
  pickup_last_time: "22:00",
  delivery_timing_enabled: true,
  delivery_min_lead_minutes: 30,
  delivery_slot_minutes: 30,
  delivery_last_target_time: "21:00",
};

const media = (slug: string) => `/media/menu/${slug}.jpg`;
const staticMedia = (slug: string) => `${import.meta.env.BASE_URL}media/menu/${slug}.jpg`;

function item(
  id: string,
  categoryID: string,
  title: string,
  description: string,
  priceMinor: number,
  sortOrder: number,
  photoPath = "",
  weightText = "",
  allergenText = "",
): MenuItem {
  return {
    id,
    category_id: categoryID,
    title,
    description,
    price_minor: priceMinor,
    original_price_minor: priceMinor,
    discount_percent: 0,
    currency: "RSD",
    photo_path: photoPath,
    weight_text: weightText,
    min_quantity: 1,
    allergen_text: allergenText,
    sort_order: sortOrder,
    version: 1,
  };
}

export const demoCategories: Category[] = [
  {
    id: "66666666-6666-6666-6666-666666666001",
    title: "Комбо",
    sort_order: 1,
    items: [
      item("77777777-7777-7777-7777-777777777001", "66666666-6666-6666-6666-666666666001", "FULL HOUSE", "12 × хинкали с мясом • 12 × хинкали с сыром • 1 × хачапури по-мегрельски • 1 × Натахтари виноград 1 л", 6282, 10, staticMedia("full-house-card"), "на 4–5 человек"),
      item("77777777-7777-7777-7777-777777777002", "66666666-6666-6666-6666-666666666001", "ONE & DONE", "5 × хинкали с мясом • 1 × хачапури по-аджарски • 1 × Натахтари 0,5 л", 2490, 20, staticMedia("one-and-done-card"), "на 1 человека"),
      item("77777777-7777-7777-7777-777777777003", "66666666-6666-6666-6666-666666666001", "DOUBLE", "5 × хинкали с мясом • 5 × хинкали с сыром • 2 × оджахури • 1 × грузинский салат • 2 × Coca-Cola 0,5 л", 5690, 30, staticMedia("double-card"), "на 2–3 человек", "грецкий орех"),
      item("77777777-7777-7777-7777-777777777004", "66666666-6666-6666-6666-666666666001", "SWEET DUO", "2 × медовик • 2 × десерт «Шоколад-вишня»", 2290, 40, staticMedia("sweet-duo-card"), "4 десерта"),
      item("77777777-7777-7777-7777-777777777005", "66666666-6666-6666-6666-666666666001", "VEGGIE", "1 × лобио • 1 × рулетики из баклажана • 1 × грузинский салат • 1 × Borjomi 0,5 л", 2110, 50, staticMedia("veggie-card"), "без мяса", "грецкий орех"),
    ],
  },
  {
    id: "33333333-3333-3333-3333-333333333001",
    title: "Хачапури и горячие блюда",
    sort_order: 10,
    items: [
      item("44444444-4444-4444-4444-444444444001", "33333333-3333-3333-3333-333333333001", "Аджарский хачапури", "Лодочка с сыром и яйцом.", 1120, 10, adjarian),
      item("44444444-4444-4444-4444-444444444002", "33333333-3333-3333-3333-333333333001", "Мегрельский хачапури", "Круглый хачапури с сыром внутри и сверху.", 1190, 20, media("megrelski-hacapuri")),
      item("44444444-4444-4444-4444-444444444003", "33333333-3333-3333-3333-333333333001", "Оджахури с мясом", "Говядина, картофель, красная паприка, зелень.", 1330, 30, media("adzahuri-sa-mesom")),
      item("44444444-4444-4444-4444-444444444004", "33333333-3333-3333-3333-333333333001", "Чкмерули", "Куриное мясо без кости в сливочно-чесночном соусе.", 1120, 40, media("ckmeruli")),
    ],
  },
  {
    id: "33333333-3333-3333-3333-333333333002",
    title: "Соусы",
    sort_order: 20,
    items: [
      item("44444444-4444-4444-4444-444444444005", "33333333-3333-3333-3333-333333333002", "Сацебели", "Томатная основа, специи, зелень.", 210, 10, media("sacebeli")),
      item("44444444-4444-4444-4444-444444444006", "33333333-3333-3333-3333-333333333002", "Сливочно-чесночный соус", "Сливочный соус с чесноком.", 140, 20, media("kremasti-sos-sa-belim-lukom")),
    ],
  },
  {
    id: "33333333-3333-3333-3333-333333333003",
    title: "Супы",
    sort_order: 30,
    items: [
      item("44444444-4444-4444-4444-444444444007", "33333333-3333-3333-3333-333333333003", "Лобио без мяса", "Фасолевый суп без мяса.", 350, 10, media("lobio-bez-mesa")),
    ],
  },
  {
    id: "33333333-3333-3333-3333-333333333004",
    title: "Салаты и закуски",
    sort_order: 40,
    items: [
      item("44444444-4444-4444-4444-444444444008", "33333333-3333-3333-3333-333333333004", "Салат «Тбилиси»", "Говядина, фасоль, красная паприка, лук, грецкий орех, чеснок, зелень.", 1050, 10, media("salata-tbilisi"), "", "грецкий орех"),
      item("44444444-4444-4444-4444-444444444009", "33333333-3333-3333-3333-333333333004", "Грузинский салат", "Помидор, огурец, лук, грецкий орех, масло.", 630, 20, media("gruzijska-salata"), "", "грецкий орех"),
      item("44444444-4444-4444-4444-444444444010", "33333333-3333-3333-3333-333333333004", "Рулетики из баклажана", "Ореховая начинка, зелень.", 770, 30, media("rolnice-od-patlidzana"), "", "грецкий орех"),
    ],
  },
  {
    id: "33333333-3333-3333-3333-333333333005",
    title: "Десерты",
    sort_order: 50,
    items: [
      item("44444444-4444-4444-4444-444444444011", "33333333-3333-3333-3333-333333333005", "Медовик", "Медовые коржи и нежный крем.", 630, 10, media("medovik")),
      item("44444444-4444-4444-4444-444444444012", "33333333-3333-3333-3333-333333333005", "Пирожное «Картошка»", "Шоколадный десерт из бисквитной крошки и какао.", 532, 20, media("kolac-krompir")),
    ],
  },
  {
    id: "33333333-3333-3333-3333-333333333006",
    title: "Напитки",
    sort_order: 60,
    items: [
      item("44444444-4444-4444-4444-444444444013", "33333333-3333-3333-3333-333333333006", "Натакхари с грушей 0.5 л", "Грузинский газированный лимонад со вкусом груши.", 588, 45, media("natakhtari-pear-05l"), "0.5 л"),
      item("44444444-4444-4444-4444-444444444021", "33333333-3333-3333-3333-333333333006", "Натакхари с грушей 1 л", "Грузинский газированный лимонад со вкусом груши.", 910, 15, media("natakhtari-pear-1l"), "1 л"),
      item("44444444-4444-4444-4444-444444444014", "33333333-3333-3333-3333-333333333006", "Вода Rosa негазированная", "", 140, 20, media("rosa-still-water")),
      item("44444444-4444-4444-4444-444444444015", "33333333-3333-3333-3333-333333333006", "Вода Knjaz Milos газированная", "", 280, 30, media("knjaz-milos-sparkling-water")),
      item("44444444-4444-4444-4444-444444444016", "33333333-3333-3333-3333-333333333006", "Натакхари виноград 0.5 л", "Грузинский газированный лимонад со вкусом винограда.", 588, 40, media("natakhtari-grape-05l"), "0.5 л"),
      item("44444444-4444-4444-4444-444444444017", "33333333-3333-3333-3333-333333333006", "Комбуча", "Холодный ферментированный чай.", 868, 50, media("kombucha")),
      item("44444444-4444-4444-4444-444444444018", "33333333-3333-3333-3333-333333333006", "Coca-Cola 0.33 л", "", 280, 60, media("coca-cola-033l"), "0.33 л"),
      item("44444444-4444-4444-4444-444444444019", "33333333-3333-3333-3333-333333333006", "Coca-Cola 0.5 л", "", 350, 70, media("coca-cola-05l"), "0.5 л"),
      item("44444444-4444-4444-4444-444444444020", "33333333-3333-3333-3333-333333333006", "Coca-Cola 1 л", "", 460, 80, media("coca-cola-1l"), "1 л"),
    ],
  },
].sort((a, b) => a.sort_order - b.sort_order);

export function orderStatusText(order: OrderSummary): string {
  switch (order.fulfillment_status) {
    case "NEW":
      return "Заказ принят, готовится";
    case "OUT_FOR_DELIVERY":
      return "Заказ в доставке";
    case "READY_FOR_PICKUP":
      return "Заказ готов к самовывозу";
    case "DELIVERED":
      return "Заказ доставлен";
    case "CANCELLED":
      return "Заказ отменён";
  }
}
