import type { Route } from "./types";

// A booking always belongs to Podbara. Cart and history keep their menu.
export function routeService(route: Route, hash: string) {
  if (route.name === "booking") return "podbara";
  if (route.name !== "menu") return;
  const path = hash.split("?")[0];
  if (path === "#/delivery") return "delivery";
  if (path === "#/pickup") return "podbara";
  if (path !== "#/menu") return null;
}

export function currentRoute(): Route {
  const hash = window.location.hash.replace(/^#/, "") || "/";
  const [path] = hash.split("?");
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "dish" && parts[1]) return { name: "dish", id: parts[1] };
  if (parts[0] === "order" && parts[1] && parts[2] === "add") return { name: "add", id: parts[1] };
  if (parts[0] === "cart") return { name: "cart" };
  if (parts[0] === "checkout") return { name: "checkout" };
  if (parts[0] === "order" && parts[1]) return { name: "order", id: parts[1] };
  if (parts[0] === "orders") return { name: "orders" };
	if (parts[0] === "booking") return { name: "booking" };
  if (parts[0] === "support") return { name: "support" };
  if (parts[0] === "terms") return { name: "terms" };
  if (parts[0] === "returns") return { name: "returns" };
  if (parts[0] === "privacy") return { name: "privacy" };
  return { name: "menu" };
}

export function routeFromStartParam(route: Route, startParam: string): Route {
  if (route.name === "menu" && startParam === "booking") return { name: "booking" };
  return route;
}

export function routeToHash(route: Route): string {
  switch (route.name) {
    case "menu":
      return "#/menu";
    case "dish":
      return `#/dish/${route.id}`;
    case "add":
      return `#/order/${route.id}/add`;
    case "cart":
      return "#/cart";
    case "checkout":
      return "#/checkout";
    case "order":
      return `#/order/${route.id}`;
    case "orders":
      return "#/orders";
		case "booking":
			return "#/booking";
    case "support":
      return "#/support";
    case "terms":
      return "#/terms";
    case "returns":
      return "#/returns";
    case "privacy":
      return "#/privacy";
  }
}

export function navigate(route: Route): void {
  window.location.hash = routeToHash(route);
}

export function replaceRoute(route: Route): void {
  window.location.replace(routeToHash(route));
}
