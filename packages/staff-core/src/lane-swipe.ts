// Only a deliberate horizontal gesture changes the visible lane. Never mutate an order on swipe.
export function laneSwipe(select: (next: boolean) => void) {
  let start: { x: number; y: number } | undefined;
  return {
    onTouchStart(event: {
      target: EventTarget;
      touches: TouchList | ArrayLike<{ clientX: number; clientY: number }>;
    }) {
      start = undefined;
      if (
        event.touches.length !== 1 ||
        (event.target as Element).closest(
          "button,a,input,select,textarea,summary",
        )
      )
        return;
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    },
    onTouchEnd(event: {
      changedTouches: ArrayLike<{ clientX: number; clientY: number }>;
    }) {
      const first = start;
      start = undefined;
      const end = event.changedTouches[0];
      if (!first || !end) return;
      const dx = end.clientX - first.x;
      if (
        Math.abs(dx) >= 72 &&
        Math.abs(dx) > 2 * Math.abs(end.clientY - first.y)
      )
        select(dx < 0);
    },
    onTouchCancel() {
      start = undefined;
    },
  };
}
