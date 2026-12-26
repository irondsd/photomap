import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** How much of the info sheet shows: its first line, half the screen, or up to the viewer's buttons. */
export type SheetSnap = "peek" | "half" | "full";
export type SheetHeights = Record<SheetSnap, number>;

/** The handle and one line of text. */
const PEEK = 70;
/** Speed (px/ms) from which letting go is a flick to the next position. */
const FLICK = 0.4;
/** This much above the peek the rest of the sheet starts to show. */
const TUCKED = 8;

/** `top` is what stays free above a full sheet; `safeBottom` is the phone's home bar. */
export function sheetHeights(viewport: number, top: number, safeBottom: number): SheetHeights {
  const peek = PEEK + safeBottom;
  const full = Math.max(peek, viewport - top);
  return { peek, half: Math.min(full, Math.max(peek, Math.round(viewport / 2))), full };
}

/** Where a sheet let go at height `h` comes to rest. `velocity` is positive upwards. */
export function settleSnap(h: number, velocity: number, heights: SheetHeights): SheetSnap {
  const order: SheetSnap[] = ["peek", "half", "full"];
  if (velocity >= FLICK) return order.find((s) => heights[s] > h) ?? "full";
  if (velocity <= -FLICK) return order.findLast((s) => heights[s] < h) ?? "peek";
  return order.reduce((a, b) => (Math.abs(heights[b] - h) < Math.abs(heights[a] - h) ? b : a));
}

/** Tapping the handle goes up one position, and from the top back down. */
export const nextSnap = (s: SheetSnap): SheetSnap => (s === "peek" ? "half" : s === "half" ? "full" : "peek");

/** Past either end the sheet gives way only a little. */
const resist = (h: number, { peek, full }: SheetHeights) =>
  h > full ? full + (h - full) * 0.2 : h < peek ? peek - (peek - h) * 0.3 : h;

interface SheetOptions {
  /** The viewer: `--sheet` (the sheet's height) and `--inset` (what the photo leaves free) are set on it. */
  rootRef: RefObject<HTMLElement | null>;
  sheetRef: RefObject<HTMLElement | null>;
  /** Scrolls, but only when the sheet is full: below that a drag moves the sheet instead. */
  bodyRef: RefObject<HTMLElement | null>;
  /** On narrow screens; elsewhere the panel is a sidebar. */
  enabled: boolean;
  open: boolean;
  snap: SheetSnap;
  onSnap(s: SheetSnap): void;
  /** The photo is zoomed: a tucked sheet gets out of the way, without the photo moving into its place. */
  away: boolean;
  /** Called on every frame, with the height the photo should leave free. */
  onInset(px: number): void;
}

export function useSheet(options: SheetOptions) {
  const { rootRef, sheetRef, bodyRef, enabled, open, snap, away } = options;
  const latest = useRef(options);
  latest.current = options;
  const height = useRef(0);
  const heights = useRef<SheetHeights>({ peek: 0, half: 0, full: 0 });
  const frame = useRef(0);
  const started = useRef(false);
  /** Stepped aside for a zoom, or still on the way back from it. */
  const aside = useRef(false);
  /** Stays mounted until it has slid out. */
  const [leaving, setLeaving] = useState(false);
  const [tucked, setTucked] = useState(true);
  const [viewport, setViewport] = useState(0);

  const place = (h: number) => {
    height.current = h;
    const { peek, half } = heights.current;
    // Over half, the sheet slides over the photo rather than squeezing it to nothing.
    let inset = Math.min(h, half);
    if (latest.current.open && aside.current) inset = Math.max(peek, inset);
    const style = rootRef.current!.style;
    style.setProperty("--sheet", `${h}px`);
    style.setProperty("--inset", `${inset}px`);
    latest.current.onInset(inset);
    setTucked(h <= peek + TUCKED);
  };
  const stop = () => {
    const moving = frame.current !== 0;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    return moving;
  };
  const target = () => {
    const o = latest.current;
    return !o.open || (o.away && o.snap === "peek") ? 0 : heights.current[o.snap];
  };
  const moveTo = (to: number) => {
    stop();
    const from = height.current;
    const finish = () => {
      frame.current = 0;
      place(to);
      if (!latest.current.away) aside.current = false;
      if (!latest.current.open) setLeaving(false);
    };
    if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
    const duration = Math.min(340, 200 + Math.abs(to - from) * 0.3);
    let start = 0;
    const step = (now: number) => {
      start ||= now;
      const t = Math.min(1, (now - start) / duration);
      if (t === 1) return finish();
      place(from + (to - from) * (1 - (1 - t) ** 3));
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };

  useEffect(() => {
    const el = rootRef.current!;
    const ro = new ResizeObserver(() => setViewport(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [rootRef]);

  useLayoutEffect(() => {
    const root = rootRef.current!;
    if (!enabled) {
      stop();
      started.current = false;
      height.current = 0;
      for (const p of ["--sheet", "--sheet-full", "--inset"]) root.style.removeProperty(p);
      latest.current.onInset(0);
      setLeaving(false);
      return;
    }
    const top = root.querySelector<HTMLElement>(".viewer-top")?.offsetHeight ?? 0;
    const safeBottom = parseFloat(getComputedStyle(root).getPropertyValue("--safe-bottom")) || 0;
    heights.current = sheetHeights(root.clientHeight, top, safeBottom);
    root.style.setProperty("--sheet-full", `${heights.current.full}px`);
    if (away) aside.current = true;
    if (open) setLeaving(true);
    if (snap !== "full") bodyRef.current?.scrollTo({ top: 0 });
    // Already in its place when the viewer opens; from then on it moves.
    if (started.current) moveTo(target());
    else place(target());
    started.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest is refs.
  }, [enabled, open, snap, away, viewport]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // ------------------------------------------------------------ dragging
  const drag = useRef<{ y: number; from: number; samples: { y: number; t: number }[] } | null>(null);
  /** The mouse moved the handle, so the click that follows isn't one. */
  const dragged = useRef(false);

  const start = (y: number, t: number) => {
    stop();
    drag.current = { y, from: height.current, samples: [{ y, t }] };
  };
  const move = (y: number, t: number) => {
    const g = drag.current!;
    g.samples = [...g.samples.filter((s) => t - s.t <= 100), { y, t }];
    place(resist(g.from + g.y - y, heights.current));
  };
  const end = (t: number, cancelled = false) => {
    const g = drag.current;
    drag.current = null;
    if (!g) return;
    const last = g.samples.at(-1)!;
    const first = g.samples.find((s) => t - s.t <= 100);
    const velocity = first && last.t > first.t ? (first.y - last.y) / (last.t - first.t) : 0;
    const to = cancelled ? latest.current.snap : settleSnap(height.current, velocity, heights.current);
    // The effect above takes it there when the position changes; otherwise it only has to go back.
    if (to === latest.current.snap) moveTo(target());
    else latest.current.onSnap(to);
  };

  const present = enabled && (open || leaving);
  // Touch events, not pointer events: only these can take a drag back from the browser's own scrolling.
  useEffect(() => {
    const el = sheetRef.current;
    if (!present || !el) return;
    let from: { x: number; y: number; t: number; mode: "undecided" | "sheet" | "other"; caught: boolean } | null = null;
    const finish = (e: TouchEvent, cancelled: boolean) => {
      if (!from) return;
      if (from.mode === "sheet") end(e.timeStamp, cancelled);
      // Touched while moving and let go: carry on.
      else if (from.caught) moveTo(target());
      from = null;
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length > 1) return finish(e, true);
      // Fields and the location picker's map have drags of their own.
      if ((e.target as Element).closest("input, textarea, .picker-map")) return;
      const { clientX: x, clientY: y } = e.touches[0]!;
      from = { x, y, t: e.timeStamp, mode: "undecided", caught: stop() };
    };
    const onMove = (e: TouchEvent) => {
      if (!from || from.mode === "other") return;
      const { clientX: x, clientY: y } = e.touches[0]!;
      if (from.mode === "undecided") {
        const dx = x - from.x;
        const dy = y - from.y;
        const body = bodyRef.current;
        const full = height.current >= heights.current.full - 1;
        const scrolls = full && !!body?.contains(e.target as Node);
        // Scrolling has to be claimed on the first move, or the browser starts it.
        const slop = scrolls ? 1 : 6;
        if (Math.hypot(dx, dy) < slop) return;
        if (Math.abs(dx) > Math.abs(dy) || (scrolls && (dy < 0 || body!.scrollTop > 0))) {
          from.mode = "other";
          if (from.caught) moveTo(target());
          return;
        }
        from.mode = "sheet";
        // From the touch itself: a quick flick can be over in a single move.
        start(from.y + Math.sign(dy) * slop, from.t);
      }
      if (e.cancelable) e.preventDefault();
      move(y, e.timeStamp);
    };
    const onEnd = (e: TouchEvent) => finish(e, false);
    const onCancel = (e: TouchEvent) => finish(e, true);
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onCancel);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest is refs.
  }, [present]);

  /** For the handle, in a narrow window with a mouse. */
  const handleProps = {
    onPointerDown: (e: React.PointerEvent) => {
      dragged.current = false;
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      start(e.clientY, e.timeStamp);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse" || !drag.current) return;
      if (Math.abs(e.clientY - drag.current.y) > 4) dragged.current = true;
      if (dragged.current) move(e.clientY, e.timeStamp);
    },
    onPointerUp: (e: React.PointerEvent) => e.pointerType === "mouse" && end(e.timeStamp, !dragged.current),
    onPointerCancel: (e: React.PointerEvent) => e.pointerType === "mouse" && end(e.timeStamp, true),
  };

  return { present, tucked, handleProps, wasDragged: () => dragged.current };
}
