import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Locale } from "./types";
import { createPortal } from "react-dom";

export function Sheet({
  title,
  onDismiss,
  children,
  locale,
}: {
  title: string;
  onDismiss(): void;
  children: ReactNode;
  locale: Locale;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      document.body.style.overflow = previous;
      dialog.close();
    };
  }, []);
  return createPortal(
    <dialog
      className="sheet"
      ref={ref}
      aria-label={title}
      onClose={(event) => {
        if (!event.currentTarget.open && event.currentTarget.isConnected)
          onDismiss();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) ref.current?.close();
      }}
    >
      <div className="sheet-inner">
        <button
          className="sheet-close"
          type="button"
          autoFocus
          aria-label={
            locale === "ru" ? "Закрыть" : locale === "sr" ? "Zatvori" : "Close"
          }
          onClick={() => ref.current?.close()}
        >
          ×
        </button>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

export function useMenuPosition(visible: boolean) {
  const saved = useRef({ top: 0, combo: 0 });
  useLayoutEffect(() => {
    if (!visible) return;
    const old = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const rail = document.getElementById("combo-strip");
    if (rail) rail.scrollLeft = saved.current.combo;
    window.scrollTo(0, saved.current.top);
    return () => {
      saved.current = { top: window.scrollY, combo: rail?.scrollLeft || 0 };
      history.scrollRestoration = old;
    };
  }, [visible]);
}

export function CategoryBar({
  groups,
  label,
}: {
  groups: { key: string; title: string }[];
  label: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const [active, setActive] = useState(groups[0]?.key);
  const ids = groups.map((group) => group.key).join("|");
  useLayoutEffect(() => {
    const nav = ref.current!;
    const headings = ids
      .split("|")
      .map((id) => document.getElementById("section-" + id)!);
    let frame = 0;
    function update() {
      frame = 0;
      const top = nav.getBoundingClientRect().bottom + 12;
      let index = 0;
      for (let i = 1; i < headings.length; i++) {
        if (headings[i].getBoundingClientRect().top > top) break;
        index = i;
      }
      if (
        window.scrollY > 0 &&
        innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 3
      )
        index = headings.length - 1;
      setActive(headings[index].id.slice(8));
    }
    const track = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    addEventListener("scroll", track, { passive: true });
    addEventListener("resize", track);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("scroll", track);
      removeEventListener("resize", track);
    };
  }, [ids]);
  useLayoutEffect(() => {
    const nav = ref.current!;
    const button = nav.querySelector<HTMLElement>('[aria-current="true"]');
    if (button)
      nav.scrollLeft =
        button.offsetLeft - (nav.clientWidth - button.offsetWidth) / 2;
  }, [active, ids]);
  return (
    <nav ref={ref} className="categories" aria-label={label}>
      {groups.map(({ key, title }) => (
        <button
          key={key}
          aria-current={active === key}
          onClick={() => {
            setActive(key);
            document
              .getElementById("section-" + key)
              ?.scrollIntoView({
                block: "start",
                behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
                  ? "auto"
                  : "smooth",
              });
          }}
        >
          {title}
        </button>
      ))}
    </nav>
  );
}
