import type { ComponentChildren, JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

export interface SheetProps {
  children: ComponentChildren;
  visible: boolean;
  side: "bottom" | "left" | "right";
  /** Escape and the backdrop call this. The caller closes the sheet (sets `visible` false). */
  onClose?: () => void;
  /** Show semi-transparent backdrop (default true; never shown when `modal` is false) */
  overlay?: boolean;
  /**
   * A modal dialog (default true). False makes it a panel beside the page: no backdrop, no
   * `aria-modal`, Tab can leave it and the page behind stays usable. Escape inside it still
   * closes it.
   */
  modal?: boolean;
  /** CSS z-index for the panel; overlay sits at zIndex - 1 */
  zIndex?: number;
  /** Names the dialog: the id of its heading. */
  "aria-labelledby"?: string;
  /** Names the dialog when it has no heading to point at. */
  "aria-label"?: string;
  id?: string;
  class?: string;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A panel that slides in from one side (or up from the bottom).
 *
 * While visible it is a modal dialog: focus moves to its first control on open and Tab stays
 * inside; Escape and the backdrop call `onClose`; on close, focus goes back to where it was
 * (unless something else has taken it). With `modal={false}` it is a non-modal dialog: focus
 * still moves in and back, and Escape inside it closes it, but nothing else is blocked. Name it with `aria-labelledby` (its heading's id).
 * It stays in the page while hidden (so it can slide out), out of reach of Tab and screen
 * readers.
 */
const Sheet = ({
  children,
  visible,
  side,
  onClose,
  overlay = true,
  modal = true,
  zIndex = 1500,
  "aria-labelledby": labelledBy,
  "aria-label": label,
  id,
  class: className,
}: SheetProps) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Focus in on open, back out on close. Layout effects (here and below), so an Escape pressed
  // in the first frame after opening already finds focus inside and the listener in place.
  useLayoutEffect(() => {
    if (!visible) return;
    const panel = panelRef.current;
    if (!panel) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel).focus();
    return () => {
      const active = document.activeElement;
      const focusIsLost =
        !active || active === document.body || !active.isConnected || panel.contains(active);
      if (focusIsLost && previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [visible]);

  // Modal only: an Escape pressed while focus is nowhere in the sheet (it fell to the page
  // body) is still the sheet's, unless another modal dialog is open on top of it (that one owns
  // it). A non-modal sheet leaves the page's Escapes to the page.
  useLayoutEffect(() => {
    if (!visible || !modal) return;
    const panel = panelRef.current;
    if (!panel) return;
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Node && panel.contains(event.target)) return;
      const otherModal = Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
        (el) => el !== panel,
      );
      if (otherModal) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current?.();
    };
    document.addEventListener("keydown", onDocumentKeyDown, true);
    return () => document.removeEventListener("keydown", onDocumentKeyDown, true);
  }, [visible, modal]);

  const onKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      // Keys pressed inside don't reach the page: this Escape doesn't also close a panel behind.
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current?.();
      return;
    }
    if (event.key !== "Tab" || !modal) return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || active === panel)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      {overlay && modal && (
        <div
          class={`sheet__overlay${visible ? " sheet__overlay--visible" : ""}`}
          style={{ zIndex: zIndex - 1 }}
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <div
        ref={panelRef}
        id={id}
        class={[`sheet sheet--${side}`, visible ? "sheet--visible" : "", className]
          .filter(Boolean)
          .join(" ")}
        style={{ zIndex }}
        role="dialog"
        aria-modal={(visible && modal) || undefined}
        // Hidden: out of reach of Tab, clicks and screen readers (also while it slides out).
        aria-hidden={visible ? undefined : "true"}
        inert={!visible}
        aria-labelledby={labelledBy}
        aria-label={label}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </>
  );
};

export default Sheet;
