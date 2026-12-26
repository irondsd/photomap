import { useEffect, useRef, useState } from "react";
import { AlbumDialog } from "./AlbumViews";
import { afterOverlayClose } from "./history";

interface ConfirmOptions {
  title: string;
  text: string;
  /** The button that goes ahead, named after what it does. */
  action: string;
  danger?: boolean;
}

let show: ((options: ConfirmOptions, answer: (ok: boolean) => void) => void) | null = null;

/** Asks before something that can't be undone from the app. Resolves once the dialog is gone. */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => (show ? show(options, resolve) : resolve(false)));
}

/** Renders the questions from `confirmAction`; mounted once, in App. */
export function ConfirmHost() {
  const [request, setRequest] = useState<(ConfirmOptions & { answer(ok: boolean): void }) | null>(null);
  const open = useRef(false);

  useEffect(() => {
    show = (options, answer) => {
      // One question at a time.
      if (open.current) return answer(false);
      open.current = true;
      setRequest({ ...options, answer });
    };
    return () => {
      show = null;
    };
  }, []);

  if (!request) return null;
  const close = () => {
    open.current = false;
    setRequest(null);
  };
  return (
    <ConfirmDialog
      {...request}
      onCancel={() => {
        close();
        request.answer(false);
      }}
      onConfirm={() => {
        if (!open.current) return;
        // What follows may close an overlay too: it waits for the dialog to give back its history entry.
        afterOverlayClose(() => request.answer(true));
        close();
      }}
    />
  );
}

function ConfirmDialog({
  title,
  text,
  action,
  danger,
  onCancel,
  onConfirm,
}: ConfirmOptions & { onCancel(): void; onConfirm(): void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    (danger ? cancel : confirm).current?.focus();
    // The viewer and the gallery listen for keys on the window; Esc here is only for the dialog.
    const swallow = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener("keydown", swallow, true);
    return () => window.removeEventListener("keydown", swallow, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens.
  }, []);

  return (
    <AlbumDialog title={title} onClose={onCancel} busy={false}>
      <p className="confirm-text">{text}</p>
      <div className="row confirm-actions">
        <button type="button" className="btn" ref={cancel} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className={`btn ${danger ? "btn-danger-solid" : "btn-primary"}`}
          ref={confirm}
          onClick={onConfirm}
        >
          {action}
        </button>
      </div>
    </AlbumDialog>
  );
}
