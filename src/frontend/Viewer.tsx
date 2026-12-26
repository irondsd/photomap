import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type SyntheticEvent } from "react";
import {
  formatBytes,
  formatDate,
  formatDateTime,
  formatExposure,
  formatOffset,
  formatYear,
  localStorageGet,
  localStorageSet,
  nearestTagged,
  nf,
  bumpThumb,
  thumbStamp,
  type Points,
} from "./data";
import { Editor, type EditResult } from "./Editor";
import { editedSize, type Edits } from "../edits/model";
import { DatePicker, toDateInput, type DateInput } from "./DatePicker";
import { LocationPicker } from "./LocationPicker";
import { MiniMap } from "./MiniMap";
import type { LatLon } from "./coords";
import { useZoom, type SwipeDirection } from "./zoom";
import { SLIDE_GAP, useSlide } from "./slide";
import { nextSnap, useSheet, type SheetSnap } from "./sheet";
import { confirmAction } from "./Confirm";
import { useBackToClose } from "./history";
import { albumRequest } from "./AlbumViews";
import { Icon, IconButton } from "./Icons";
import { usePhotoUrls } from "./photoVisibility";
import { withPhotoVisibility } from "../photo-visibility";
import type { AlbumSummary } from "../albums";
import type { PhotoPerson } from "../people/store";
import { NARROW, TOUCH, useMediaQuery } from "./media";

interface PhotoDetail {
  id: number;
  path: string;
  name: string;
  rel_dir: string;
  kind: "photo" | "raw" | "video";
  size: number;
  taken_local: number | null;
  tz_offset: number | null;
  time_source: string | null;
  gps_source: string | null;
  lat: number | null;
  lon: number | null;
  alt: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  camera: string | null;
  lens: string | null;
  iso: number | null;
  fnumber: number | null;
  exposure: number | null;
  focal: number | null;
  country: string | null;
  /** Saved in Photomap; the file itself is unchanged. */
  edits: Edits | null;
  /** The edits can be written into the file (JPEG, PNG, WebP, TIFF). */
  writable: boolean;
}

interface ViewerProps {
  points: Points;
  /** Photo ids, not point indices: the points array is reloaded (and reordered) when the index changes. */
  ids: Uint32Array;
  index: number;
  /** Point index of a photo id in the current `points`. */
  indexOf(id: number): number | undefined;
  onIndex(i: number): void;
  onClose(): void;
  onShowOnMap?(i: number): void;
  /** The photo's location, date or edits were changed; the caller should reload the index. */
  onLocationChange(): void;
  /** The photo was moved to the Trash and is gone from the index. */
  onDeleted(id: number): void;
  favorites: ReadonlySet<number>;
  albumsRevision: number;
  albumPickerOpen: boolean;
  onAddToAlbum(id: number): void;
  peopleRevision: number;
  /** Open a recognized person's group from this photo. */
  onOpenPerson(id: number): void;
  onFavorite(id: number, favorite: boolean): Promise<void>;
  onChangePrivacy(ids: number[], makePrivate: boolean): Promise<void>;
}

async function sendEdits(url: string, method: string, edits?: Edits): Promise<PhotoDetail> {
  const r = await fetch(url, {
    method,
    headers: edits ? { "content-type": "application/json" } : undefined,
    body: edits ? JSON.stringify({ edits }) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "Something went wrong");
  return j;
}

const GPS_SOURCE_NOTE: Record<string, string> = {
  "inferred:burst": "Estimated: a photo with GPS was taken within minutes",
  "inferred:stay": "Estimated: photos before and after were taken at this spot",
  "inferred:home": "Estimated: probably home — photos before and after were taken here",
  "inferred:nearby": "Rough estimate: a photo with GPS was taken nearby within the hour",
  "inferred:series": "Estimated from the photos with GPS before and after this series",
};

const TIME_SOURCE_NOTE: Record<string, string> = {
  filename: "Date guessed from the file name",
  "filename-utc": "Date taken from the timestamp in the file name",
  gps: "Date from the GPS clock (the camera recorded none)",
  "gps-date": "Only the day is known, from the GPS data",
  original: "Date copied from the original of this edited copy",
  sequence: "Estimated from the photos numbered before and after it",
  edited: "Estimated from when it was edited — the photo was taken on or shortly before this day",
  folder: "Only the year is known, from the folder name",
  mtime: "Date taken from the file's modified time — may be wrong",
  exif: "Time zone unknown",
  "video-local": "Camera clock (GoPro); time zone from the location",
};

const DAY_ONLY = new Set(["gps-date", "edited", "manual-date"]);
const MANUAL_DATE = new Set(["manual", "manual-date"]);

/** Only as precise as the source allows: a year from a folder name isn't "1 Jan, 00:00". */
function formatTaken(t: number, source: string | null): string {
  if (source === "folder") return formatYear(t);
  if (source && DAY_ONLY.has(source)) return formatDate(t);
  return formatDateTime(t);
}

/** What the date fields start with: as much as is known, nothing for a guess from the file's modified time. */
function dateInputOf(d: PhotoDetail): DateInput | null {
  if (d.taken_local == null || d.time_source == null || d.time_source === "mtime" || d.time_source === "folder")
    return null;
  return toDateInput(d.taken_local, !DAY_ONLY.has(d.time_source));
}

async function sendDate(url: string, v: DateInput | null): Promise<PhotoDetail> {
  const r = await fetch(url, {
    method: v ? "POST" : "DELETE",
    headers: v ? { "content-type": "application/json" } : undefined,
    body: v ? JSON.stringify({ date: v.date, time: v.time || null }) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "Couldn't save the date");
  return j;
}

async function sendLocation(url: string, c: LatLon | null): Promise<PhotoDetail> {
  const r = await fetch(url, {
    method: c ? "POST" : "DELETE",
    headers: c ? { "content-type": "application/json" } : undefined,
    body: c ? JSON.stringify(c) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? "Couldn't save the location");
  return j;
}

function formatDuration(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, "0")}`;
}

/** One photo or video on the strip. The neighbours are laid out too, so they're loaded before they slide in. */
function PhotoSlide({
  step,
  settled,
  isVideo,
  small,
  large,
  original,
  name,
  imgRef,
  animate,
  style,
  onLoad,
}: {
  /** 0 for the photo being viewed, ±1 for its neighbours. */
  step: number;
  /** False while the photo being viewed is still sliding in. */
  settled: boolean;
  isVideo: boolean;
  small: string;
  large: string;
  original: string;
  name: string;
  imgRef: RefObject<HTMLImageElement | null>;
  animate: boolean;
  style: CSSProperties | undefined;
  onLoad(e: SyntheticEvent<HTMLImageElement>): void;
}) {
  const current = step === 0;
  const [loaded, setLoaded] = useState(false);
  const [playable, setPlayable] = useState(false);
  const showVideo = isVideo && current && settled;
  useEffect(() => {
    if (!showVideo) setPlayable(false);
  }, [showVideo]);
  return (
    <div
      className={`viewer-slide ${current ? "is-current" : ""}`}
      style={{ left: `calc(${step} * (100% + ${SLIDE_GAP}px))` }}
      aria-hidden={!current}
    >
      <img src={small} alt="" className="viewer-media viewer-placeholder" aria-hidden />
      {/* For a video, its poster: shown while it slides in, until the video has a frame of its own. */}
      {!(showVideo && playable) && (
        <img
          ref={current && !isVideo ? imgRef : undefined}
          src={large}
          alt={current && !isVideo ? name : ""}
          className={`viewer-media ${loaded ? "is-loaded" : ""} ${current && animate ? "is-animating" : ""}`}
          style={current && !isVideo ? style : undefined}
          fetchPriority={current ? "auto" : "low"}
          draggable={false}
          onLoad={(e) => {
            setLoaded(true);
            if (current && !isVideo) onLoad(e);
            // Decoded ahead, so the first frame of a swipe doesn't have to wait for it.
            else e.currentTarget.decode().catch(() => {});
          }}
        />
      )}
      {showVideo && (
        <video
          src={original}
          poster={large}
          controls
          autoPlay
          playsInline
          className="viewer-media"
          onLoadedData={() => setPlayable(true)}
        />
      )}
    </div>
  );
}

function SetByYou({ what, disabled, onReset }: { what: string; disabled: boolean; onReset(): void }) {
  return (
    <div className="dim small">
      Set by you ·{" "}
      <button
        type="button"
        className="text-btn"
        disabled={disabled}
        onClick={onReset}
        title={`Go back to the ${what} stored in the file`}
      >
        Reset
      </button>
    </div>
  );
}

interface Notice {
  text: string;
  undo?: () => Promise<void>;
}

export function Viewer({
  points,
  ids,
  index,
  indexOf,
  onIndex,
  onClose,
  onShowOnMap,
  onLocationChange,
  onDeleted,
  favorites,
  albumsRevision,
  albumPickerOpen,
  onAddToAlbum,
  peopleRevision,
  onOpenPerson,
  onFavorite,
  onChangePrivacy,
}: ViewerProps) {
  useBackToClose(onClose);
  const { visibility, photoUrl, thumbnail } = usePhotoUrls();
  const id = ids[index]!;
  const i = indexOf(id);
  const isPrivate = i != null && points.isPrivate[i] === 1;
  const isVideo = i != null && points.kind[i] === 2;
  const [detail, setShownDetail] = useState<PhotoDetail | null>(null);
  /** Details by photo, the neighbours' too, so the info keeps up with swiping. */
  const details = useRef(new Map<number, PhotoDetail>());
  const setDetail = (p: PhotoDetail) => {
    details.current.set(p.id, p);
    setShownDetail(p);
  };
  const narrow = useMediaQuery(NARROW);
  const touch = useMediaQuery(TOUCH);
  /** The info panel: a sidebar, or on narrow screens a sheet that is dragged between three positions. */
  const infoKey = narrow ? "pm.infoSheet" : "pm.info";
  const [showInfo, setShowInfo] = useState(() => localStorageGet(infoKey) !== "0");
  const [snap, setSnap] = useState<SheetSnap>("peek");
  const [inset, setInset] = useState(0);
  const viewerRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const sheetBody = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [editingDate, setEditingDate] = useState(false);
  /** The photo editor is open. */
  const [editingPhoto, setEditingPhoto] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [membership, setMembership] = useState<{ id: number; albums: Pick<AlbumSummary, "id" | "name">[] } | null>(
    null,
  );
  const [people, setPeople] = useState<{ id: number; people: PhotoPerson[] } | null>(null);
  const [pendingStar, setPendingStar] = useState<{ id: number; favorite: boolean } | null>(null);
  const favorite = pendingStar?.id === id ? pendingStar.favorite : favorites.has(id);
  const [notice, setShownNotice] = useState<(Notice & { key: number }) | null>(null);
  const noticeKey = useRef(0);
  const setNotice = (n: string | Notice | null) =>
    setShownNotice(n ? { ...(typeof n === "string" ? { text: n } : n), key: ++noticeKey.current } : null);
  const [working, setWorking] = useState(false);
  const hint = useMemo(() => (editing && i != null ? nearestTagged(points, i) : null), [editing, points, i]);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const d = detail?.id === id ? detail : (details.current.get(id) ?? null);
  const shown = d?.width && d.height ? (d.edits ? editedSize(d.width, d.height, d.edits) : [d.width, d.height]) : null;
  const pixels = d?.kind === "photo" && shown ? Math.max(...shown) : null;
  const stamp = thumbStamp(id);
  const { stripRef, slide, settled } = useSlide(stageRef, id, index > 0, index < ids.length - 1, (step) =>
    onIndex(index + step),
  );
  const onSwipe = (direction: SwipeDirection) => {
    if (direction === "down") {
      if (narrow && showInfo && snap !== "peek") setSnap("peek");
      else onClose();
    } else if (narrow) {
      if (showInfo) setSnap(snap === "peek" ? "half" : "full");
      else toggleInfo();
    }
  };
  const zoom = useZoom(stageRef, imgRef, pixels, !isVideo, id, slide, onSwipe, inset);
  const sheet = useSheet({
    rootRef: viewerRef,
    sheetRef,
    bodyRef: sheetBody,
    enabled: narrow,
    open: showInfo,
    snap,
    onSnap: setSnap,
    away: zoom.zoomed,
    onInset: setInset,
  });
  /** The first line of the sheet is all there is to see. */
  const tucked = narrow && sheet.tucked;
  /** The map is only made once it can be seen, not for every photo swiped past. */
  const [mapSeen, setMapSeen] = useState(!tucked);
  useEffect(() => {
    if (!tucked) setMapSeen(true);
  }, [tucked]);
  // Changing the date or location needs the room.
  const changing = editing || editingDate;
  const wasChanging = useRef(false);
  useEffect(() => {
    if (changing) setSnap("full");
    else if (wasChanging.current) setSnap("half");
    wasChanging.current = changing;
  }, [changing]);
  /** Photo id whose original has been decoded and replaces the 2048px preview. */
  const [fullId, setFullId] = useState<number | null>(null);
  const fullRequested = useRef<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    albumRequest<Pick<AlbumSummary, "id" | "name">[]>(
      withPhotoVisibility(`photos/${id}/albums`, visibility),
      "GET",
      undefined,
      ac.signal,
    )
      .then((albums) => setMembership({ id, albums }))
      .catch(() => {});
    return () => ac.abort();
  }, [id, albumsRevision, visibility]);

  useEffect(() => {
    const ac = new AbortController();
    albumRequest<PhotoPerson[]>(withPhotoVisibility(`photos/${id}/people`, visibility), "GET", undefined, ac.signal)
      .then((found) => setPeople({ id, people: found }))
      .catch(() => {});
    return () => ac.abort();
  }, [id, peopleRevision, visibility]);

  const toggleFavorite = async () => {
    if (pendingStar) return;
    setPendingStar({ id, favorite: !favorite });
    try {
      await onFavorite(id, !favorite);
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setPendingStar(null);
    }
  };

  useEffect(() => {
    setEditing(false);
    setEditingDate(false);
    setEditingPhoto(false);
    setMenu(false);
    setNotice(null);
    setMapSeen(!tucked);
    const ac = new AbortController();
    const load = async (photo: number): Promise<PhotoDetail> => {
      const r = await fetch(photoUrl(`/api/photos/${photo}`), { signal: ac.signal });
      if (!r.ok) throw new Error("Couldn't load the photo's details");
      return r.json();
    };
    load(id)
      .then((p) => {
        setDetail(p);
        for (const near of [ids[index + 1], ids[index - 1]])
          if (near != null && !details.current.has(near))
            load(near)
              .then((n) => details.current.set(near, n))
              .catch(() => {});
      })
      .catch(() => {});
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per photo, not when the list around it changes.
  }, [id, visibility]);

  // Zoomed in, the preview runs out of pixels: swap in the original if the browser can show it (not RAW;
  // HEIC only in Safari — a failed decode just keeps the preview).
  // An edited photo zooms into a full-size render of its edits instead.
  const wantFull = zoom.zoomed && d?.kind === "photo";
  const fullSrc = photoUrl(d?.edits ? `/edited/${id}?v=${stamp}` : `/original/${id}`);
  useEffect(() => {
    if (!wantFull || fullRequested.current === fullSrc) return;
    fullRequested.current = fullSrc;
    const im = new Image();
    im.src = fullSrc;
    im.decode().then(
      () => setFullId(id),
      () => {},
    );
  }, [wantFull, id, fullSrc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The editor has keys of its own.
      if (editingPhoto || albumPickerOpen) return;
      // Typing coordinates must not flip photos or close the viewer.
      if ((e.target as HTMLElement)?.closest?.("input, textarea")) return;
      if (e.key === "Escape" && menu) {
        setMenu(false);
        menuButton.current?.focus();
      } else if (e.key === "Escape" && zoom.zoomed) zoom.reset();
      else if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" && index < ids.length - 1) onIndex(index + 1);
      else if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (e.key === "i") toggleInfo();
      else if (e.key === "e" && d && !isVideo) setEditingPhoto(true);
      else if (!isVideo && (e.key === "+" || e.key === "=")) zoom.zoomBy(2);
      else if (!isVideo && e.key === "-") zoom.zoomBy(0.5);
      else if (!isVideo && e.key === "0") zoom.reset();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A horizontal wheel (or sideways swipe) flips photos, one per flick: the travel adds up to a notch's
  // worth before it steps, then the rest of that flick is ignored until the wheel pauses — or, if it keeps
  // turning, for a moment, so a long steady turn walks through photos at a calm pace instead of racing.
  const wheelNav = useRef({ acc: 0, lockedUntil: 0, lastEvent: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      const dx = e.deltaX * unit;
      if (!dx || Math.abs(dx) <= Math.abs(e.deltaY * unit)) return;
      // Keep the browser's swipe-to-go-back from firing.
      e.preventDefault();
      if (editingPhoto || zoom.zoomed) return;
      const s = wheelNav.current;
      const now = e.timeStamp;
      const quiet = now - s.lastEvent > 180;
      s.lastEvent = now;
      if (quiet) s.lockedUntil = 0;
      if (now < s.lockedUntil) return;
      if (quiet || Math.sign(dx) !== Math.sign(s.acc)) s.acc = 0;
      s.acc += dx;
      if (Math.abs(s.acc) < 40) return;
      const next = index + Math.sign(s.acc);
      s.acc = 0;
      s.lockedUntil = now + 450;
      if (next >= 0 && next < ids.length) onIndex(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  function toggleInfo() {
    localStorageSet(infoKey, showInfo ? "0" : "1");
    // Asked for, so not just a line of it. Hiding it leaves the position alone while it slides out.
    if (!showInfo) setSnap("half");
    setShowInfo(!showInfo);
  }

  const saveLocation = async (c: LatLon | null) => {
    const updated = await sendLocation(photoUrl(`/api/photos/${id}/location`), c);
    setDetail(updated);
    setEditing(false);
    onLocationChange();
  };
  const showError = (err: unknown) => setNotice((err as Error).message);
  /** For changes that are easy to take back: done at once, with Undo in the notice instead of a question first. */
  const withUndo = async (text: string, change: () => Promise<void>, undo: () => Promise<void>) => {
    setWorking(true);
    try {
      await change();
      setNotice({ text, undo });
    } catch (err) {
      showError(err);
    } finally {
      setWorking(false);
    }
  };
  const resetLocation = () => {
    if (d?.lat == null || d.lon == null) return;
    const before = { lat: d.lat, lon: d.lon };
    void withUndo(
      "Location reset to what the file says.",
      () => saveLocation(null),
      () => saveLocation(before),
    );
  };
  const saveDate = async (v: DateInput | null) => {
    const updated = await sendDate(photoUrl(`/api/photos/${id}/date`), v);
    setDetail(updated);
    setEditingDate(false);
    onLocationChange();
  };
  const resetDate = () => {
    const before = d && dateInputOf(d);
    if (!before) return;
    void withUndo(
      "Date reset to what the file says.",
      () => saveDate(null),
      () => saveDate(before),
    );
  };
  // The menu closes on a click anywhere else.
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".menu-wrap")) setMenu(false);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);

  /** The edits changed: images on the page load again, and the index (aspect ratios) too. */
  const editsChanged = (updated: PhotoDetail | null) => {
    if (updated) setDetail(updated);
    bumpThumb(id);
    setFullId(null);
    fullRequested.current = null;
    zoom.reset();
    onLocationChange();
  };
  const finishEditing = (r: EditResult) => {
    setEditingPhoto(false);
    if (!r) return;
    if (r.kind === "saved") {
      editsChanged(r.detail as PhotoDetail);
      setNotice("Edits saved. The original file is unchanged.");
    } else {
      onLocationChange();
      setNotice(`Saved a copy as ${r.name}.`);
    }
  };
  const revertEdits = () => {
    const before = d?.edits;
    menuButton.current?.focus();
    setMenu(false);
    if (!before) return;
    const url = photoUrl(`/api/photos/${id}/edits`);
    void withUndo(
      "Reverted to the original.",
      async () => editsChanged(await sendEdits(url, "DELETE")),
      async () => editsChanged(await sendEdits(url, "PUT", before)),
    );
  };
  const writeEdits = async () => {
    menuButton.current?.focus();
    setMenu(false);
    if (!d) return;
    const ok = await confirmAction({
      title: "Write edits into the file?",
      text: `${d.name} is replaced with the edited version. Its original pixels are gone for good, and this can't be undone.`,
      action: "Write into file",
      danger: true,
    });
    if (!ok) return;
    setWorking(true);
    try {
      editsChanged(await sendEdits(photoUrl(`/api/photos/${id}/edits/apply`), "POST"));
      setNotice(`Edits written into ${d.name}.`);
    } catch (err) {
      showError(err);
    } finally {
      setWorking(false);
    }
  };

  const deletePhoto = async () => {
    menuButton.current?.focus();
    setMenu(false);
    if (!d) return;
    const ok = await confirmAction({
      title: `Delete this ${isVideo ? "video" : "photo"}?`,
      text: `${d.name} moves to the Trash. It's removed from Photomap too, along with its edits and any date or location you set here.`,
      action: "Move to Trash",
      danger: true,
    });
    if (!ok) return;
    setWorking(true);
    try {
      const r = await fetch(photoUrl(`/api/photos/${id}`), { method: "DELETE" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Couldn't delete the photo");
      onDeleted(id);
    } catch (err) {
      showError(err);
    } finally {
      setWorking(false);
    }
  };

  const settings =
    d &&
    [
      d.fnumber && `ƒ/${+d.fnumber.toFixed(1)}`,
      formatExposure(d.exposure),
      d.iso && `ISO ${d.iso}`,
      d.focal && `${+d.focal.toFixed(1)} mm`,
    ].filter(Boolean);

  return (
    <div className="viewer" role="dialog" aria-modal="true" ref={viewerRef}>
      <div
        ref={stageRef}
        className={`viewer-stage ${isVideo ? "" : "is-zoomable"} ${zoom.zoomed ? "is-zoomed" : ""} ${zoom.panning ? "is-panning" : ""}`}
        onClick={(e) => e.target === e.currentTarget && !zoom.wasDrag() && onClose()}
        {...zoom.handlers}
      >
        <div className="viewer-strip" ref={stripRef}>
          {[-1, 0, 1].map((step) => {
            const sid = ids[index + step];
            const j = sid != null ? indexOf(sid) : undefined;
            if (sid == null || j == null) return null;
            return (
              // Keyed by photo: the neighbour that slides in is the same element, already loaded.
              <PhotoSlide
                key={sid}
                step={step}
                settled={settled}
                isVideo={points.kind[j] === 2}
                small={thumbnail(sid, "s")}
                large={step === 0 && fullId === id ? fullSrc : thumbnail(sid, "l")}
                original={photoUrl(`/original/${sid}`)}
                name={d?.name ?? ""}
                imgRef={imgRef}
                animate={zoom.animate}
                style={zoom.imgProps.style}
                onLoad={zoom.imgProps.onLoad}
              />
            );
          })}
        </div>
        <div className="viewer-top">
          <span className="viewer-pos">
            {nf.format(index + 1)} / {nf.format(ids.length)}
          </span>
          <div className="viewer-top-actions">
            <IconButton
              name="star"
              label={favorite ? "Remove from Favorites" : "Add to Favorites"}
              className="btn-overlay viewer-star"
              aria-pressed={favorite}
              disabled={pendingStar != null}
              onClick={() => void toggleFavorite()}
            />
            {!isVideo && (
              <IconButton
                name="edit"
                label="Edit (E)"
                className="btn-overlay"
                disabled={!d || working}
                onClick={() => setEditingPhoto(true)}
              />
            )}
            <IconButton
              name="info"
              label="Info (I)"
              className="btn-overlay"
              aria-pressed={showInfo}
              onClick={toggleInfo}
            />
            <div className="menu-wrap">
              <IconButton
                name="more"
                label="More"
                ref={menuButton}
                className="btn-overlay"
                aria-expanded={menu}
                aria-controls={menu ? "viewer-actions" : undefined}
                disabled={working}
                onClick={() => setMenu((m) => !m)}
              />
              {menu && (
                <div className="menu" id="viewer-actions">
                  <button
                    onClick={() => {
                      menuButton.current?.focus();
                      setMenu(false);
                      onAddToAlbum(id);
                    }}
                  >
                    <Icon name="addAlbum" /> Add to album…
                  </button>
                  <button
                    onClick={async () => {
                      menuButton.current?.focus();
                      setMenu(false);
                      setWorking(true);
                      try {
                        await onChangePrivacy([id], !isPrivate);
                      } catch (err) {
                        setNotice((err as Error).message);
                      } finally {
                        setWorking(false);
                      }
                    }}
                  >
                    <Icon name="lock" /> {isPrivate ? "Remove from Private" : "Make private"}
                  </button>
                  {d?.edits && (
                    <>
                      <button onClick={revertEdits}>
                        <Icon name="revert" /> Revert to original
                      </button>
                      <button
                        onClick={writeEdits}
                        disabled={!d.writable}
                        title={
                          d.writable
                            ? undefined
                            : "Only JPEG, PNG, WebP and TIFF files can be rewritten. Save a copy instead."
                        }
                      >
                        <Icon name="write" /> Write edits into file…
                      </button>
                    </>
                  )}
                  <hr />
                  <button
                    className="menu-danger"
                    onClick={deletePhoto}
                    disabled={!d}
                    title="Move the file to the Trash and remove it from Photomap"
                  >
                    <Icon name="trash" /> Delete…
                  </button>
                </div>
              )}
            </div>
            {(!showInfo || narrow) && (
              <IconButton name="close" label="Close (Esc)" className="btn-overlay" onClick={onClose} />
            )}
          </div>
        </div>
        {notice && (
          <div
            className={`viewer-notice ${notice.undo ? "has-undo" : ""}`}
            role="status"
            onAnimationEnd={() => setNotice(null)}
            key={notice.key}
          >
            {notice.text}
            {notice.undo && (
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  setNotice(null);
                  notice.undo!().catch(showError);
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
        {index > 0 && (
          <button className="viewer-nav viewer-prev" onClick={() => onIndex(index - 1)} aria-label="Previous">
            ‹
          </button>
        )}
        {index < ids.length - 1 && (
          <button className="viewer-nav viewer-next" onClick={() => onIndex(index + 1)} aria-label="Next">
            ›
          </button>
        )}
      </div>

      {(narrow ? sheet.present : showInfo) && (
        <aside
          ref={sheetRef}
          className={`viewer-info viewer-details ${editing ? "is-editing" : ""} ${tucked ? "is-tucked" : ""}`}
          data-snap={narrow ? snap : undefined}
          aria-label="Photo information"
          onClick={tucked ? () => setSnap("half") : undefined}
          onWheel={
            // There's nothing to scroll until it's full.
            narrow && snap !== "full"
              ? (e) => Math.abs(e.deltaY) > 4 && setSnap(e.deltaY > 0 ? "full" : "peek")
              : undefined
          }
        >
          {narrow ? (
            <button
              type="button"
              className="viewer-sheet-handle"
              aria-label={snap === "full" ? "Show less info" : "Show more info"}
              aria-expanded={snap !== "peek"}
              {...sheet.handleProps}
              onClick={(e) => {
                e.stopPropagation();
                if (!sheet.wasDragged()) setSnap(nextSnap(snap));
              }}
            />
          ) : (
            <IconButton name="close" label="Close (Esc)" className="viewer-close" onClick={onClose} />
          )}
          <div className="viewer-sheet-body" ref={sheetBody} inert={tucked}>
            {!d ? (
              <div className="dim">Loading…</div>
            ) : (
              <>
                {editingDate ? (
                  <section>
                    <h4>{dateInputOf(d) ? "Change date" : "Add date"}</h4>
                    <DatePicker
                      initial={dateInputOf(d)}
                      hint={
                        d.time_source === "folder" && d.taken_local != null
                          ? `The folder name says ${formatYear(d.taken_local)}.`
                          : null
                      }
                      onSave={saveDate}
                      onCancel={() => setEditingDate(false)}
                    />
                  </section>
                ) : (
                  <section>
                    <div className="viewer-heading">
                      <h3>{d.taken_local != null ? formatTaken(d.taken_local, d.time_source) : "Unknown date"}</h3>
                      {narrow && d.country && <span className="viewer-place dim">· {d.country}</span>}
                      {dateInputOf(d) && (
                        <IconButton name="edit" label="Change date" onClick={() => setEditingDate(true)} />
                      )}
                    </div>
                    <div className="dim">
                      {formatOffset(d.tz_offset)}
                      {d.time_source && MANUAL_DATE.has(d.time_source) && (
                        <SetByYou what="date" disabled={working} onReset={resetDate} />
                      )}
                      {d.time_source && TIME_SOURCE_NOTE[d.time_source] && (
                        <div className="note">{TIME_SOURCE_NOTE[d.time_source]}</div>
                      )}
                    </div>
                    {!dateInputOf(d) && (
                      <button className="btn btn-small" onClick={() => setEditingDate(true)}>
                        Add date
                      </button>
                    )}
                  </section>
                )}

                {editing ? (
                  <section>
                    <h4>{d.lat != null ? "Change location" : "Add location"}</h4>
                    <LocationPicker
                      initial={d.lat != null && d.lon != null ? { lat: d.lat, lon: d.lon } : null}
                      hint={hint}
                      onSave={saveLocation}
                      onCancel={() => setEditing(false)}
                    />
                  </section>
                ) : d.lat != null && d.lon != null ? (
                  <section>
                    <div className="viewer-heading">
                      <h4>Location</h4>
                      <IconButton name="edit" label="Change location" onClick={() => setEditing(true)} />
                    </div>
                    {!narrow ? (
                      <MiniMap lat={d.lat} lon={d.lon} />
                    ) : (
                      // A still map, so dragging on it drags the sheet.
                      <div className="minimap-still">
                        {mapSeen ? <MiniMap lat={d.lat} lon={d.lon} still /> : <div className="minimap" />}
                        {i != null && onShowOnMap && (
                          <button type="button" aria-label="Show on map" onClick={() => onShowOnMap(i)} />
                        )}
                      </div>
                    )}
                    {/* On a phone the first line has it. */}
                    {!(narrow && d.country) && <div>{d.country ?? "Unknown country"}</div>}
                    {d.gps_source === "manual" && (
                      <SetByYou what="location" disabled={working} onReset={resetLocation} />
                    )}
                    {d.gps_source && GPS_SOURCE_NOTE[d.gps_source] && (
                      <div className="note">{GPS_SOURCE_NOTE[d.gps_source]}</div>
                    )}
                    <div className="dim mono">
                      {d.lat.toFixed(5)}, {d.lon.toFixed(5)}
                      {d.alt != null && ` · ${Math.round(d.alt)} m`}
                    </div>
                    <div className="row">
                      {i != null && onShowOnMap && (
                        <button className="btn btn-small" onClick={() => onShowOnMap(i)}>
                          Show on map
                        </button>
                      )}
                      <a
                        className="btn btn-small"
                        href={`https://www.google.com/maps/search/?api=1&query=${d.lat},${d.lon}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open in Google Maps
                      </a>
                    </div>
                  </section>
                ) : (
                  <section>
                    <h4>Location</h4>
                    <div className="dim">No location data</div>
                    <button className="btn btn-small" onClick={() => setEditing(true)}>
                      Add location
                    </button>
                  </section>
                )}

                {membership?.id === id && membership.albums.length > 0 && (
                  <section>
                    <h4>Albums</h4>
                    <ul className="viewer-albums">
                      {membership.albums.map((album) => (
                        <li key={album.id}>
                          <Icon name="album" />
                          <span>{album.name}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {people?.id === id && people.people.length > 0 && (
                  <section>
                    <h4>People</h4>
                    <ul className="viewer-people">
                      {people.people.map((person) => (
                        <li key={person.id}>
                          <button onClick={() => onOpenPerson(person.id)} title="Show all photos of this person">
                            <span className="viewer-face">
                              <Icon name="person" />
                              <img
                                src={withPhotoVisibility(`/api/faces/${person.faceId}/cover`, visibility)}
                                alt=""
                                loading="lazy"
                                draggable={false}
                                onError={(event) => {
                                  event.currentTarget.hidden = true;
                                }}
                              />
                            </span>
                            <span className={person.name ? undefined : "dim"}>{person.name ?? "Unnamed"}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {(d.camera || !!settings?.length) && (
                  <section>
                    <h4>Camera</h4>
                    {d.camera && <div>{d.camera}</div>}
                    {d.lens && <div className="dim">{d.lens}</div>}
                    {settings && settings.length > 0 && <div className="dim">{settings.join(" · ")}</div>}
                  </section>
                )}

                <section>
                  <h4>File</h4>
                  <div className="break">{d.name}</div>
                  {d.edits && <div className="note">Edited in Photomap — the file itself is unchanged</div>}
                  <div className="dim">
                    {[
                      d.width && d.height && `${d.width} × ${d.height}`,
                      formatBytes(d.size),
                      d.duration && formatDuration(d.duration),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  <div className="dim break small">{d.path}</div>
                  <div className="row">
                    {/* It opens Finder on the computer, which is no help from a phone. */}
                    {!touch && (
                      <button
                        className="btn btn-small"
                        onClick={() => fetch(photoUrl(`/api/reveal/${id}`), { method: "POST" })}
                      >
                        Show in Finder
                      </button>
                    )}
                    <a
                      className="btn btn-small"
                      href={isPrivate ? photoUrl(`/original/${id}`) : `/original/${id}`}
                      download={isPrivate ? d.name : undefined}
                      target={isPrivate ? undefined : "_blank"}
                      rel="noreferrer"
                    >
                      {isPrivate ? "Download original" : d.edits ? "Open original file" : "Open original"}
                    </a>
                  </div>
                </section>
              </>
            )}
          </div>
        </aside>
      )}
      {/* Over the viewer rather than instead of it: the stage keeps its listeners. */}
      {editingPhoto && d && <Editor photo={{ id, name: d.name, edits: d.edits }} onDone={finishEditing} />}
    </div>
  );
}
