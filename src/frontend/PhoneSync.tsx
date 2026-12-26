import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBackToClose } from "./history";
import { Icon } from "./Icons";
import {
  folderLabel,
  folderSummary,
  formatBytes,
  plural,
  sendToApp,
  syncFraction,
  syncHeadline,
  syncNeedsAttention,
  usePhoneSync,
  type AppSyncState,
  type DailySchedule,
  type DailyStatus,
  type PhoneFolder,
} from "./phoneApp";

/** How long a finished sync's toast stays up when there's nothing to look at. */
const DONE_TOAST_MS = 3500;

/** Where a sync is: a bar, the file going up, and what went wrong. Shared by the toast and the Library tab. */
function SyncDetails({ state }: { state: AppSyncState }) {
  const p = state.progress;
  const r = state.result;
  const fraction = p ? syncFraction(p) : null;
  return (
    <div className="phone-sync-details">
      {state.running && (
        <div className="progress">
          <div
            className="progress-fill"
            style={{ width: fraction === null ? "100%" : `${Math.round(fraction * 100)}%` }}
            data-indeterminate={fraction === null || undefined}
          />
        </div>
      )}
      {p?.phase === "checking" && (
        <div className="dim small">
          {plural(p.scanned, "file")} checked, {p.missing.toLocaleString()} to send
        </div>
      )}
      {p?.phase === "uploading" && p.current && (
        <div className="dim small phone-sync-file">
          {p.current}
          {p.bytesTotal > 0 && ` · ${formatBytes(p.bytesSent)} of ${formatBytes(p.bytesTotal)}`}
        </div>
      )}
      {p?.phase === "uploading" && p.failed > 0 && (
        <div className="error small">{plural(p.failed, "file")} failed so far</div>
      )}
      {!state.running && r && (
        <div className="dim small">
          {plural(r.uploaded, "file")} sent, {r.present.toLocaleString()} already in Photomap
        </div>
      )}
      {!state.running && r?.stopped && <div className="error small">{r.stopped}</div>}
      {!state.running && r && r.failed.length > 0 && (
        <div className="phone-sync-failures">
          <div className="error small">Sync again to retry them.</div>
          {r.failed.slice(0, 5).map((f) => (
            <div key={f.filename} className="dim small break">
              {f.filename}: {f.error}
            </div>
          ))}
        </div>
      )}
      {state.notice && (
        <div className="small">
          {state.notice.text}{" "}
          {state.notice.settings && (
            <button className="btn btn-small" onClick={() => sendToApp({ type: "settings" })}>
              Open settings
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ToastIcon({ state }: { state: AppSyncState }) {
  if (state.running) return <span className="spinner" aria-hidden />;
  if (syncNeedsAttention(state)) return <span className="phone-sync-alert" aria-hidden>!</span>;
  return <Icon name="check" />;
}

/**
 * A small pill while the phone app syncs, which expands into the details on a tap. It lingers on a
 * finished sync only when something went wrong.
 */
export function SyncToast({ onOpenSettings }: { onOpenSettings(): void }) {
  const state = usePhoneSync();
  const [expanded, setExpanded] = useState(false);
  /** The run whose toast was closed, or timed out. */
  const [hiddenRun, setHiddenRun] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const run = state?.run ?? 0;
  const running = state?.running ?? false;
  const attention = state ? syncNeedsAttention(state) : false;
  const finishedAt = state?.finishedAt ?? null;

  // A clean finish shows briefly, then goes.
  useEffect(() => {
    if (running || attention || finishedAt === null) return;
    const left = finishedAt + DONE_TOAST_MS - Date.now();
    if (left <= 0) return;
    setNow(Date.now());
    const t = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(t);
  }, [run, running, attention, finishedAt]);

  const visible =
    !!state &&
    run > 0 &&
    hiddenRun !== run &&
    (running ||
      attention ||
      (expanded && finishedAt !== null) ||
      (finishedAt !== null && now - finishedAt < DONE_TOAST_MS));

  useEffect(() => {
    if (!visible) setExpanded(false);
  }, [visible]);

  if (!state || !visible) return null;

  const fraction = state.progress ? syncFraction(state.progress) : null;
  const headline = syncHeadline(state);

  if (!expanded) {
    return (
      <button
        className="phone-sync-toast"
        data-state={state.running ? "running" : attention ? "attention" : "done"}
        onClick={() => setExpanded(true)}
        aria-label={`${headline}. Show sync details`}
      >
        <ToastIcon state={state} />
        <span role="status">{headline}</span>
        {state.running && fraction !== null && <span className="dim">{Math.round(fraction * 100)}%</span>}
      </button>
    );
  }

  return (
    <div className="phone-sync-toast phone-sync-toast-open" role="dialog" aria-label="Phone sync">
      <div className="phone-sync-toast-head">
        <ToastIcon state={state} />
        <strong role="status">{headline}</strong>
        <button className="btn btn-ghost btn-small" onClick={() => setExpanded(false)} aria-label="Collapse">
          <Icon name="close" />
        </button>
      </div>
      <SyncDetails state={state} />
      <div className="phone-sync-toast-actions">
        <button className="btn btn-small btn-ghost" onClick={onOpenSettings}>
          Phone sync settings
        </button>
        {state.running ? (
          <button className="btn btn-small" onClick={() => sendToApp({ type: "stop" })}>
            Stop
          </button>
        ) : (
          <button className="btn btn-small" onClick={() => setHiddenRun(run)}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

function ScheduleForm({ schedule, saving }: { schedule: DailySchedule; saving: boolean }) {
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [minute, setMinute] = useState(schedule.minute);
  const [skipLowBattery, setSkipLowBattery] = useState(schedule.skipLowBattery);
  const time = Number.isFinite(minute)
    ? [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":")
    : "";
  const changed = enabled !== schedule.enabled || minute !== schedule.minute || skipLowBattery !== schedule.skipLowBattery;

  return (
    <form className="phone-sync-card" onSubmit={(event) => {
      event.preventDefault();
      sendToApp({ type: "schedule", enabled, minute: Number.isFinite(minute) ? minute : schedule.minute, skipLowBattery });
    }}>
      <label className="row phone-sync-schedule-option">
        <input type="checkbox" checked={enabled} disabled={saving} onChange={(event) => setEnabled(event.target.checked)} />
        <strong>Sync once a day</strong>
      </label>
      {enabled && (
        <>
          <label className="row phone-sync-schedule-option">
            <span>Sync time</span>
            <input type="time" required value={time} disabled={saving} onChange={(event) => {
              const value = event.target.valueAsNumber;
              setMinute(Number.isFinite(value) ? value / 60_000 : NaN);
            }} />
          </label>
          <label className="row phone-sync-schedule-option">
            <input type="checkbox" checked={skipLowBattery} disabled={saving} onChange={(event) => setSkipLowBattery(event.target.checked)} />
            <span>Skip if battery is below 20%</span>
          </label>
          <div className="dim small">Runs on wifi only. Android may start it later if the phone is asleep or away from wifi.</div>
        </>
      )}
      {changed && (
        <button type="submit" className="btn btn-small phone-sync-schedule-save" disabled={saving}>
          {saving ? "Saving…" : "Save schedule"}
        </button>
      )}
    </form>
  );
}

/** How the last scheduled sync went. It ran unseen, so this is the only place that says. */
function DailyStatusLine({ status }: { status: DailyStatus }) {
  const when = new Date(status.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  if (status.outcome === "done") {
    return (
      <div className="dim small">
        Last daily sync {when}. {status.uploaded > 0 ? `${plural(status.uploaded, "file")} sent.` : "Nothing new to send."}
      </div>
    );
  }
  if (status.outcome === "skipped") {
    return (
      <div className="dim small">
        Daily sync skipped {when}. {status.message}
      </div>
    );
  }
  return (
    <div className="small">
      <div className="error">
        Daily sync didn&apos;t finish {when}.{status.uploaded > 0 && ` ${plural(status.uploaded, "file")} sent.`}
      </div>
      {status.message}{" "}
      {status.outcome === "settings" && (
        <button type="button" className="btn btn-small" onClick={() => sendToApp({ type: "settings" })}>
          Open settings
        </button>
      )}
    </div>
  );
}

/** The phone's folders, each with a tick for whether it syncs. Ticks apply straight away. */
function PhoneFolders({ folders, running, onBack }: { folders: PhoneFolder[]; running: boolean; onBack(): void }) {
  const section = useRef<HTMLElement>(null);
  useBackToClose(onBack);
  // It takes the place of the sync settings, which may have been scrolled down.
  useLayoutEffect(() => {
    section.current?.closest(".library-panel")?.scrollTo(0, 0);
  }, []);

  const on = folders.filter((f) => f.on).length;
  const all = on === folders.length;
  return (
    <section ref={section}>
      <div className="phone-folders-head">
        <button type="button" className="btn btn-ghost" onClick={onBack} aria-label="Back to Phone Sync" autoFocus>
          <Icon name="back" />
        </button>
        <h3>Phone folders</h3>
      </div>
      <p className="dim small">
        New folders on this phone sync too, until you turn them off here. Turning a folder off keeps what&apos;s already
        in Photomap.
      </p>
      {running ? (
        <div className="row phone-folders-bar">
          <span className="small">Stop the sync to change folders.</span>
          <button type="button" className="btn btn-small" onClick={() => sendToApp({ type: "stop" })}>
            Stop syncing
          </button>
        </div>
      ) : (
        <div className="row phone-folders-bar">
          <span className={on > 0 ? "dim small" : "phone-folders-none small"} role="status">
            {on > 0 ? `${on.toLocaleString()} of ${folders.length.toLocaleString()} on` : "Nothing will sync"}
          </span>
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => sendToApp({ type: "folders", ids: folders.map((f) => f.id), on: !all })}
          >
            {all ? "Turn all off" : "Turn all on"}
          </button>
        </div>
      )}
      <ul className="phone-folders">
        {folders.map((f) => {
          const label = folderLabel(f, folders);
          return (
            <li key={f.id}>
              <label data-off={!f.on || undefined}>
                <input
                  type="checkbox"
                  checked={f.on}
                  disabled={running}
                  onChange={(event) => sendToApp({ type: "folders", ids: [f.id], on: event.target.checked })}
                />
                <span className="phone-folder-name">
                  <span>{f.name}</span>
                  {label !== f.name && <span className="dim small">{label}</span>}
                </span>
                <span className="dim small">{f.count.toLocaleString()}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Library → Phone sync, inside the phone app: this phone's sync rather than the pairing code. */
export function PhoneSyncPanel({ active }: { active: boolean }) {
  const state = usePhoneSync();
  const [choosing, setChoosing] = useState(false);
  if (!state) return <p className="dim">Connecting to the app…</p>;

  const { folders } = state;
  // Not behind another tab, where it would take a press of Back that seems to do nothing.
  if (active && choosing && folders?.length) {
    return <PhoneFolders folders={folders} running={state.running} onBack={() => setChoosing(false)} />;
  }
  const noFolders = !!folders?.length && !folders.some((f) => f.on);

  const last = state.finishedAt && !state.running ? new Date(state.finishedAt).toLocaleString() : null;
  return (
    <section className="phone-sync-panel">
      <div className="row phone-sync-connected small">
        <span className="phone-sync-dot" aria-hidden />
        <span>
          Connected to {state.server} · <span className="mono">{state.host}</span>
        </span>
      </div>

      <div className="phone-sync-card">
        <div className="row phone-sync-card-head">
          {state.running ? <span className="spinner" aria-hidden /> : null}
          <strong role="status">{syncHeadline(state)}</strong>
        </div>
        <SyncDetails state={state} />
        {last && <div className="dim small">Last sync {last}</div>}
      </div>

      <div className="dim small">Sync photos and videos from the last</div>
      <div className="segmented phone-sync-ranges" role="group" aria-label="Sync range">
        {state.ranges.map((r) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={state.range === r.id}
            disabled={state.running}
            onClick={() => sendToApp({ type: "range", id: r.id })}
          >
            {r.label}
          </button>
        ))}
      </div>
      <p className="dim small">
        Photomap syncs by itself whenever you open the app. Files already in the library are skipped, so a longer range
        only takes longer to check.
      </p>

      {!!folders?.length && (
        <button type="button" className="phone-folders-row" onClick={() => setChoosing(true)}>
          <span>
            <strong>Phone folders</strong>
            <span className={noFolders ? "phone-folders-none small" : "dim small"}>{folderSummary(folders)}</span>
          </span>
          <Icon name="forward" />
        </button>
      )}

      {state.running ? (
        <button className="btn" onClick={() => sendToApp({ type: "stop" })}>
          Stop syncing
        </button>
      ) : (
        <button className="btn btn-primary" disabled={noFolders} onClick={() => sendToApp({ type: "sync" })}>
          Sync now
        </button>
      )}

      {state.schedule && (
        <ScheduleForm
          key={JSON.stringify(state.schedule)}
          schedule={state.schedule}
          saving={state.scheduleSaving ?? false}
        />
      )}
      {state.schedule?.enabled && state.dailyStatus && <DailyStatusLine status={state.dailyStatus} />}
      {state.scheduleError && <div className="error small" role="alert">{state.scheduleError}</div>}

      <div className="row phone-sync-pairing">
        <button className="btn btn-small btn-ghost" onClick={() => sendToApp({ type: "rescan" })}>
          Scan new code
        </button>
        <button className="btn btn-small btn-ghost danger" onClick={() => sendToApp({ type: "unpair" })}>
          Unpair this phone
        </button>
      </div>
    </section>
  );
}
