import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Space between two photos while they slide past. */
export const SLIDE_GAP = 24;
/** Speed (px/ms) from which letting go is a flick, however short the drag. */
const FLICK = 0.3;
const FLICK_MIN = 20;
/** Without a flick, how much of the screen the photo has to be dragged across. */
const FAR = 0.4;

/** The strip gives way only a little where there's no photo to slide to. */
export function resist(offset: number, canPrev: boolean, canNext: boolean): number {
  return (offset > 0 && !canPrev) || (offset < 0 && !canNext) ? offset * 0.3 : offset;
}

/**
 * Where letting go leads: 1 to the next photo, -1 to the previous one, 0 back to this one.
 * `dx` is this drag alone; `offset` is where the strip is, which differs when it was caught mid-slide.
 */
export function slideStep(offset: number, dx: number, velocity: number, width: number): -1 | 0 | 1 {
  if (Math.abs(velocity) >= FLICK) {
    // Flicking back towards the start of the drag means "never mind".
    if (Math.abs(dx) < FLICK_MIN || Math.sign(velocity) !== Math.sign(dx)) return 0;
    return velocity < 0 ? 1 : -1;
  }
  if (Math.abs(dx) < FLICK_MIN || Math.abs(offset) < width * FAR) return 0;
  return offset < 0 ? 1 : -1;
}

export interface Slide {
  /** Catch the strip mid-slide, if it's moving. */
  grab(): boolean;
  drag(dx: number, time: number): void;
  release(dx: number, time: number): void;
  cancel(): void;
}

/**
 * Drags a strip of previous, current and next photo along with a finger. The strip is moved directly, not
 * through React. On release the index changes at once and the strip, now centred on the new photo, slides
 * home from wherever the finger left it.
 */
export function useSlide(
  stageRef: RefObject<HTMLElement | null>,
  photoKey: unknown,
  canPrev: boolean,
  canNext: boolean,
  onStep: (step: -1 | 1) => void,
) {
  const stripRef = useRef<HTMLDivElement>(null);
  /** The photo that has come to rest, so a video can wait with loading and playing until it has. */
  const [settledKey, setSettledKey] = useState(photoKey);
  const animation = useRef<Animation | null>(null);
  /** Where the strip was when the finger came down, and where it is now. */
  const base = useRef(0);
  const offset = useRef(0);
  const samples = useRef<{ x: number; t: number }[]>([]);
  /** Where the new photo starts sliding from, set just before the index changes. */
  const carry = useRef<{ from: number; velocity: number } | null>(null);

  const place = (x: number) => {
    offset.current = x;
    stripRef.current!.style.transform = x ? `translateX(${x}px)` : "";
  };
  const stop = () => {
    animation.current?.cancel();
    animation.current = null;
  };
  const slideHome = (from: number, velocity: number) => {
    stop();
    place(0);
    if (!from || matchMedia("(prefers-reduced-motion: reduce)").matches) return setSettledKey(photoKey);
    const a = stripRef.current!.animate(
      [{ transform: `translateX(${from}px)` }, { transform: "translateX(0)" }],
      // As fast as the finger was going, within reason.
      {
        duration: Math.min(320, Math.max(180, Math.abs(from) / Math.max(Math.abs(velocity), 1.2))),
        easing: "cubic-bezier(0.2, 0.7, 0.2, 1)",
      },
    );
    a.onfinish = () => {
      if (animation.current !== a) return;
      animation.current = null;
      setSettledKey(photoKey);
    };
    animation.current = a;
  };

  // Before paint, so the new photo is never seen in its final place first.
  useLayoutEffect(() => {
    const c = carry.current;
    carry.current = null;
    slideHome(c?.from ?? 0, c?.velocity ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the photo changes, on refs only.
  }, [photoKey]);

  const slide: Slide = {
    grab() {
      samples.current = [];
      base.current = 0;
      if (!animation.current) return false;
      const x = new DOMMatrix(getComputedStyle(stripRef.current!).transform).m41;
      stop();
      place(x);
      base.current = x;
      return true;
    },
    drag(dx, time) {
      samples.current = [...samples.current.filter((s) => time - s.t <= 100), { x: dx, t: time }];
      place(resist(base.current + dx, canPrev, canNext));
    },
    release(dx, time) {
      const first = samples.current.find((s) => time - s.t <= 100);
      const velocity = first && time > first.t ? (dx - first.x) / (time - first.t) : 0;
      const width = stageRef.current!.clientWidth;
      const step = slideStep(offset.current, dx, velocity, width);
      if ((step === 1 && canNext) || (step === -1 && canPrev)) {
        carry.current = { from: offset.current + step * (width + SLIDE_GAP), velocity };
        onStep(step);
      } else slideHome(offset.current, 0);
    },
    cancel: () => slideHome(offset.current, 0),
  };
  return { stripRef, slide, settled: settledKey === photoKey };
}
