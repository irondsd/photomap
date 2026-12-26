import { useEffect, useRef, useState, type ComponentProps } from "react";
import { nf } from "./data";
import { Icon, IconButton } from "./Icons";

type IconName = ComponentProps<typeof Icon>["name"];

export interface SelectionAction {
  icon: IconName;
  label: string;
  title?: string;
  onClick(): void;
}

interface SelectionBarProps {
  count: number;
  busy: boolean;
  error: string;
  onClear(): void;
  /** Always in the bar. `short` is the label on phones, where it sits under the icon. */
  actions: (SelectionAction & { short: string })[];
  /** Behind ⋯, which is left out when nothing applies to the selection. */
  more: SelectionAction[];
}

export function SelectionBar({ count, busy, error, onClear, actions, more }: SelectionBarProps) {
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menu = open && more.length > 0;

  useEffect(() => {
    if (!menu) return;
    const onPointer = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".menu-wrap")) setOpen(false);
    };
    // Capturing, so Esc closes the menu before the gallery takes it to clear the selection.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      menuButton.current?.focus();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);

  return (
    <div className="selection-bar" role="toolbar" aria-label="Selection">
      <button
        type="button"
        className="btn btn-ghost icon-btn"
        onClick={onClear}
        aria-label="Clear selection"
        title="Clear selection (Esc)"
      >
        <Icon name="close" />
      </button>
      <span className="selection-count">
        {nf.format(count)}
        <span className="selection-word"> selected</span>
      </span>
      <div className="selection-actions">
        {actions.map((a) => (
          <button
            key={a.label}
            type="button"
            className="btn btn-ghost selection-action"
            aria-label={a.label}
            title={a.title}
            disabled={!count || busy}
            onClick={a.onClick}
          >
            <Icon name={a.icon} />
            <span className="selection-label">{a.label}</span>
            <span className="selection-label-short">{a.short}</span>
          </button>
        ))}
        {more.length > 0 && (
          <div className="menu-wrap">
            <IconButton
              ref={menuButton}
              name="more"
              label="More"
              className="btn-ghost"
              aria-expanded={menu}
              aria-controls={menu ? "selection-more" : undefined}
              disabled={busy}
              onClick={() => setOpen((v) => !v)}
            />
            {menu && (
              <div className="menu menu-up" id="selection-more">
                {more.map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    title={a.title}
                    onClick={() => {
                      menuButton.current?.focus();
                      setOpen(false);
                      a.onClick();
                    }}
                  >
                    <Icon name={a.icon} /> {a.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
