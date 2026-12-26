import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SyntheticEvent,
} from "react";
import type { Slide } from "./slide";

/** Pan (px, from the centred position) and scale of the photo, about the image centre. */
export interface View {
  s: number;
  x: number;
  y: number;
}
interface Pt {
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}

export const IDENTITY: View = { s: 1, x: 0, y: 0 };
const MIN_MAX_SCALE = 4;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Scale to `s` keeping the point `p` (relative to the stage centre) where it is on screen. */
export function zoomAt(v: View, s: number, p: Pt): View {
  const k = s / v.s;
  return { s, x: p.x - k * (p.x - v.x), y: p.y - k * (p.y - v.y) };
}

/** No panning past the image's edges, and none at all along a side that still fits the stage. */
export function clampPan(v: View, img: Size, stage: Size): View {
  const mx = Math.max(0, (img.w * v.s - stage.w) / 2);
  const my = Math.max(0, (img.h * v.s - stage.h) / 2);
  // `|| 0`: no -0 from clamping a negative pan into [-0, 0].
  return { s: v.s, x: clamp(v.x, -mx, mx) || 0, y: clamp(v.y, -my, my) || 0 };
}

/** Deep enough to see the original's pixels at 2×, and never less than 4×. */
export function maxScale(pixels: number | null, img: Size): number {
  const shown = Math.max(img.w, img.h);
  return pixels && shown ? Math.max(MIN_MAX_SCALE, (2 * pixels) / shown) : MIN_MAX_SCALE;
}

/**
 * The unzoomed size: fit inside the stage, never enlarged past the image's own pixels (the original's, once
 * known, so swapping the preview for the original doesn't resize it).
 */
export function fitSize(natural: Size, stage: Size, pixels: number | null): Size {
  const long = Math.max(natural.w, natural.h);
  const cap = Math.max(long, pixels ?? 0) / long;
  const k = Math.min(cap, stage.w / natural.w, stage.h / natural.h);
  return { w: natural.w * k, h: natural.h * k };
}

/**
 * Where the zoomed image goes: a real width and height plus a translation snapped to device pixels. A
 * `scale()` transform would make Chrome rasterize at a fractional scale, leaving hairline seams along its
 * tile edges.
 */
export function placement(v: View, base: Size, stage: Size, dpr: number) {
  const snap = (n: number) => Math.round(n * dpr) / dpr;
  const w = snap(base.w * v.s);
  const h = snap(base.h * v.s);
  return { w, h, left: snap((stage.w - w) / 2 + v.x), top: snap((stage.h - h) / 2 + v.y) };
}

export type SwipeDirection = "up" | "down";

/** A vertical flick: far enough, quick enough, and mostly up or down. Sideways the photos slide instead. */
export function swipeDirection(dx: number, dy: number, ms: number): SwipeDirection | null {
  const ay = Math.abs(dy);
  if (ms > 800 || ay < 70 || ay <= Math.abs(dx) * 1.5) return null;
  return dy < 0 ? "up" : "down";
}

const midpoint = (ps: Pt[]): Pt => ({
  x: ps.reduce((a, p) => a + p.x, 0) / ps.length,
  y: ps.reduce((a, p) => a + p.y, 0) / ps.length,
});
/** How far a finger moves before it's a swipe. */
const SWIPE_SLOP = 8;
/** Touches this close to a video's bottom edge are for its controls. */
const VIDEO_CONTROLS = 80;
const spread = (ps: Pt[]) => (ps.length > 1 ? Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y) : 0);

/**
 * Scroll, pinch (trackpad or touch), double-click and drag zoom for an image centred in `stage`.
 * `pixels` is the original's long side, for how far it may zoom; a new `photoKey` starts unzoomed.
 */
export function useZoom(
  stageRef: RefObject<HTMLElement | null>,
  imgRef: RefObject<HTMLImageElement | null>,
  pixels: number | null,
  enabled: boolean,
  photoKey: unknown,
  /** One finger on the unzoomed photo, for touch screens: sideways slides the photos, up and down is a flick. */
  slide: Slide,
  onSwipe: (direction: SwipeDirection) => void,
  /** Height at the bottom of the stage the unzoomed photo stays clear of. */
  inset = 0,
) {
  const [view, setView] = useState<View>(IDENTITY);
  /** The photo whose last change of view is animated: a photo sliding in must not inherit it. */
  const [animatedKey, setAnimatedKey] = useState<unknown>(null);
  const keyRef = useRef(photoKey);
  keyRef.current = photoKey;
  const setAnimate = useCallback((on: boolean) => setAnimatedKey(on ? keyRef.current : null), []);
  const [panning, setPanning] = useState(false);
  /** The shown image's own size, once loaded, and the stage's: both needed to lay the image out. */
  // Kept with the photo it belongs to rather than cleared in an effect, which could wipe the new photo's size.
  const [loadedSize, setLoadedSize] = useState<{ key: unknown; size: Size } | null>(null);
  const natural = loadedSize && loadedSize.key === photoKey ? loadedSize.size : null;
  const [stageSize, setStage] = useState<Size | null>(null);
  const stage = stageSize && { w: stageSize.w, h: Math.max(1, stageSize.h - inset) };
  const insetRef = useRef(inset);
  insetRef.current = inset;
  const viewRef = useRef(view);
  const baseRef = useRef<Size | null>(null);
  const stageSizeRef = useRef<Size | null>(null);
  const pixelsRef = useRef(pixels);
  pixelsRef.current = pixels;
  stageSizeRef.current = stage;
  const base = natural && stage ? fitSize(natural, stage, pixels) : null;
  baseRef.current = base;

  const apply = useCallback(
    (next: (v: View, max: number) => View, anim = false) => {
      const b = baseRef.current;
      const st = stageSizeRef.current;
      if (!b || !st) return;
      const v = clampPan(next(viewRef.current, maxScale(pixelsRef.current, b)), b, st);
      viewRef.current = v;
      setAnimate(anim);
      setView(v);
    },
    [setAnimate],
  );

  const zoomTo = useCallback(
    (s: number, p: Pt, anim = false) => apply((v, max) => zoomAt(v, clamp(s, 1, max), p), anim),
    [apply],
  );

  const reset = useCallback(() => {
    viewRef.current = IDENTITY;
    setAnimate(true);
    setView(IDENTITY);
  }, [setAnimate]);

  // Before paint: a preloaded photo is laid out right away, and not with the last one's zoom.
  useLayoutEffect(() => {
    viewRef.current = IDENTITY;
    setAnimate(false);
    setView(IDENTITY);
  }, [photoKey, setAnimate]);

  /** Client coordinates → relative to the stage centre, where the unpanned image centre sits. */
  const toStage = (clientX: number, clientY: number): Pt => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: clientX - r.left - r.width / 2, y: clientY - r.top - (r.height - insetRef.current) / 2 };
  };

  // The image shrinks or grows with the window and the info panel.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the stage element lives as long as the viewer.
  }, []);
  // …and the pan has to stay inside it.
  useEffect(() => {
    if (viewRef.current.s > 1) apply((v) => v);
  }, [apply, base?.w, base?.h, stage?.w, stage?.h]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || !enabled) return;
    const onWheel = (e: WheelEvent) => {
      // Not over the top bar or the arrows.
      if ((e.target as Element).closest("button, a, .viewer-top")) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dy = e.deltaY * unit;
      // Mostly sideways is a horizontal wheel or swipe: the viewer flips photos with it.
      if (!dy || Math.abs(e.deltaX * unit) > Math.abs(dy)) return;
      e.preventDefault();
      // Trackpad pinch arrives as Ctrl+wheel with small deltas: make it as fast as the fingers. Plain
      // scrolling zooms ~15% per mouse-wheel notch (~100px), eased so the steps don't jump.
      const step = e.ctrlKey ? clamp(dy, -25, 25) * 0.01 : clamp(dy, -100, 100) * 0.002;
      zoomTo(viewRef.current.s * 2 ** -step, toStage(e.clientX, e.clientY), !e.ctrlKey && Math.abs(dy) >= 50);
    };
    // Safari reports trackpad pinch as gesture events instead.
    let gestureStart = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureStart = viewRef.current.s;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      zoomTo(gestureStart * g.scale, toStage(g.clientX, g.clientY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart);
    el.addEventListener("gesturechange", onGestureChange);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the stage element lives as long as the viewer.
  }, [enabled, zoomTo]);

  // One pointer pans, two pinch; the gesture restarts whenever a finger is added or lifted.
  const pointers = useRef(new Map<number, Pt>());
  const gesture = useRef<{ view: View; mid: Pt; dist: number } | null>(null);
  /** The last press moved: it was a drag, not a click. */
  const moved = useRef(false);
  /** Where a one-finger touch started, while it can still be a swipe. */
  const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
  /** Where the finger was when the photos started to slide along with it. */
  const slidingFrom = useRef<number | null>(null);

  const startGesture = () => {
    const ps = [...pointers.current.values()];
    gesture.current = ps.length ? { view: viewRef.current, mid: midpoint(ps), dist: spread(ps) } : null;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    const first = pointers.current.size === 0;
    if (first) moved.current = false;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // A video can be swiped, but not panned or zoomed.
    if (!enabled && (e.pointerType === "mouse" || !first)) return;
    const video = e.target instanceof HTMLVideoElement ? e.target : null;
    // Buttons and overlays on the stage keep their clicks.
    if (e.target !== e.currentTarget && e.target !== imgRef.current && !video) return;
    if (video && e.clientY > video.getBoundingClientRect().bottom - VIDEO_CONTROLS) return;
    if (slidingFrom.current != null) {
      // A second finger: it's a pinch after all.
      slidingFrom.current = null;
      slide.cancel();
    }
    swipe.current =
      first && e.pointerType !== "mouse" && viewRef.current.s === 1
        ? { x: e.clientX, y: e.clientY, t: e.timeStamp }
        : null;
    pointers.current.set(e.pointerId, toStage(e.clientX, e.clientY));
    startGesture();
    if (swipe.current && slide.grab()) {
      slidingFrom.current = e.clientX;
      moved.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || !pointers.current.has(e.pointerId)) return;
    if (slidingFrom.current != null) return slide.drag(e.clientX - slidingFrom.current, e.timeStamp);
    pointers.current.set(e.pointerId, toStage(e.clientX, e.clientY));
    const ps = [...pointers.current.values()];
    const mid = midpoint(ps);
    if (!moved.current) {
      const dx = mid.x - g.mid.x;
      const dy = mid.y - g.mid.y;
      // A finger is less steady than a mouse, and has to show which way it's going.
      if (ps.length < 2 && Math.hypot(dx, dy) < (swipe.current ? SWIPE_SLOP : 4)) return;
      // Capture only once it's a drag, so a plain click still lands on what was clicked.
      moved.current = true;
      for (const id of pointers.current.keys()) e.currentTarget.setPointerCapture(id);
      if (swipe.current && Math.abs(dx) > Math.abs(dy)) {
        // From the touch itself: a quick flick can be over in a single move.
        slidingFrom.current = swipe.current.x + Math.sign(dx) * SWIPE_SLOP;
        slide.drag(0, swipe.current.t);
        return slide.drag(e.clientX - slidingFrom.current, e.timeStamp);
      }
      setPanning(true);
    }
    const dist = spread(ps);
    apply((_, max) => {
      const s = ps.length > 1 && g.dist > 0 ? clamp((g.view.s * dist) / g.dist, 1, max) : g.view.s;
      const z = zoomAt(g.view, s, g.mid);
      return { s, x: z.x + mid.x - g.mid.x, y: z.y + mid.y - g.mid.y };
    });
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    startGesture();
    if (pointers.current.size > 0) {
      swipe.current = null;
      return;
    }
    setPanning(false);
    const start = swipe.current;
    const from = slidingFrom.current;
    swipe.current = null;
    slidingFrom.current = null;
    if (from != null) return e.type === "pointercancel" ? slide.cancel() : slide.release(e.clientX - from, e.timeStamp);
    if (!start || e.type === "pointercancel" || viewRef.current.s !== 1) return;
    const direction = swipeDirection(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t);
    if (direction) onSwipe(direction);
  };

  const onDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    const b = baseRef.current;
    if (!enabled || !b || e.target !== imgRef.current) return;
    if (viewRef.current.s > 1) return reset();
    // Straight to the original's own pixels, or 2.5× if the screen already shows them all.
    const native = (pixelsRef.current ?? 0) / (Math.max(b.w, b.h) * devicePixelRatio);
    zoomTo(Math.max(2.5, native), toStage(e.clientX, e.clientY), true);
  };

  /** Zoom by a factor about the stage centre, for the keyboard. */
  const zoomBy = (k: number) => zoomTo(viewRef.current.s * k, { x: 0, y: 0 }, true);

  const measure = (img: HTMLImageElement) =>
    setLoadedSize({ key: photoKey, size: { w: img.naturalWidth, h: img.naturalHeight } });
  // A neighbour that slid in had loaded already, so there's no load event to wait for.
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth) measure(img);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per photo.
  }, [photoKey]);
  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => measure(e.currentTarget);

  // Until the image has loaded the stylesheet centres it.
  const p = base && stage && placement(view, base, stage, devicePixelRatio);
  const style: CSSProperties | undefined = p
    ? {
        position: "absolute",
        left: 0,
        top: 0,
        maxWidth: "none",
        maxHeight: "none",
        width: p.w,
        height: p.h,
        transform: `translate(${p.left}px, ${p.top}px)`,
      }
    : undefined;

  return {
    zoomed: view.s > 1,
    animate: animatedKey === photoKey,
    panning,
    reset,
    zoomBy,
    /** True right after a drag, so the stage doesn't treat its end as a click on the backdrop. */
    wasDrag: () => moved.current,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onDoubleClick },
    /** For the zoomed `<img>`. */
    imgProps: { style, onLoad },
  };
}
