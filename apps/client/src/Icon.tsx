type IconName =
  | "calendar"
  | "delivery"
  | "store"
  | "alert"
  | "arrow-left"
  | "check"
  | "chevron-down"
  | "chevron-right"
  | "location"
  | "minus"
  | "more"
  | "plus"
  | "receipt"
  | "cart"
  | "trash";

type Props = {
  name: IconName;
  size?: number;
  className?: string;
};

const paths: Record<IconName, string[]> = {
  calendar: ["M3 6q0-2 2-2h14q2 0 2 2v13q0 2-2 2H5q-2 0-2-2ZM7 2v4m10-4v4M3 9h18M8 15l3 3 5-6"],
  delivery: ["M2 5h12v12H8M2 17h2M14 9h4l4 5v3h-2m-4 0h-2M1 9h7m-6 4h4","M8 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0m12 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0"],
  store: ["M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0M9 10l1-6m5 6-1-6M5 13v7h14v-7M10 20v-5h4v5"],
  alert: ["M12 8v4", "M12 16h.01", "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"],
  "arrow-left": ["m15 18-6-6 6-6", "M9 12h12"],
  check: ["m5 12 4 4L19 6"],
  "chevron-down": ["m6 9 6 6 6-6"],
  "chevron-right": ["m9 18 6-6-6-6"],
  location: ["M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z", "M12 10h.01"],
  minus: ["M5 12h14"],
  more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  plus: ["M12 5v14", "M5 12h14"],
  receipt: ["M6 2h12v20l-3-2-3 2-3-2-3 2V2Z", "M9 7h6", "M9 11h6"],
  cart: ["M3 3h2l2.4 11.4a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.6L21 7H6", "M10 21h.01", "M18 21h.01"],
  trash: ["M3 6h18", "M8 6V4h8v2", "m19 6-1 14H6L5 6", "M10 11v5", "M14 11v5"],
};

export function Icon({ name, size = 24, className }: Props) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
