import type L from "leaflet";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { IconButton } from "toiletmap-design-system";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import type { DeveloperInfo } from "../../utils/developerControls";
import DeveloperToolsPanel, { type MapDataSummary } from "./DeveloperToolsPanel";
import { DEVELOPER_TOOLS_SHORTCUT, isDeveloperToolsShortcut } from "./stats";
import styles from "./styles";

export interface DeveloperToolsProps {
  /** The map, once Leaflet has created it. */
  map: L.Map | null;
  /** What the map has loaded (from useMapData), and its "sync now". */
  mapData: MapDataSummary;
  /** From the server-rendered page (developerInfo). */
  developer: DeveloperInfo;
  /** Whether this person's changes go live, as the server answered (src/server/writeAccess.ts). */
  canWriteDirectly: boolean;
  /** …and when not, whether it is because of queue mode. */
  queueMode?: boolean;
}

/**
 * Wide enough for the panel to sit beside the map (non-modal, so the map stays usable and the
 * Map section follows it). Narrower, the panel covers the map and is a modal dialog.
 */
export const DEVELOPER_TOOLS_SIDE_BY_SIDE_QUERY = "(min-width: 768px)";

/**
 * The one way into the developer tools: a wrench button beside the map's search bar, and
 * Shift+D anywhere on the page outside a text field. LooMap loads this module only where
 * showDeveloperControls allows (never in production), so neither exists there.
 */
export default function DeveloperTools(props: DeveloperToolsProps) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const buttonRef = useRef<HTMLButtonElement>(null);
  /**
   * Where focus goes back to on close: the button when it opened the panel (Safari doesn't
   * focus a button on click), else whatever had focus when Shift+D opened it.
   */
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const sideBySide = useMediaQuery(DEVELOPER_TOOLS_SIDE_BY_SIDE_QUERY);
  const panelId = "developer-tools";

  const close = () => {
    const active = document.activeElement;
    const panel = document.getElementById(panelId);
    // Only when focus is in the panel or nowhere: beside the map, it may be on the map now.
    const focusIsOurs = !active || active === document.body || !!panel?.contains(active);
    if (focusIsOurs) {
      const target = returnFocusRef.current;
      // Opened by Shift+D with nothing focused (just after the page loads): the Sheet would
      // leave focus on <body>, and the next Tab would leave the page. The button is nearby.
      const usable = target && target !== document.body && target.isConnected;
      (usable ? target : buttonRef.current)?.focus();
    }
    setOpen(false);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  // A layout effect, so the shortcut works from the moment the button is in the page. A plain
  // effect waits for the next paint, and a Shift+D pressed before then would be lost.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isDeveloperToolsShortcut(event)) return;
      // Another dialog (a confirmation, the add form's review) is in charge of the keyboard.
      const otherModal = Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
        (el) => el.id !== panelId,
      );
      if (otherModal) return;
      event.preventDefault();
      if (openRef.current) {
        closeRef.current();
      } else {
        returnFocusRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const label = `Developer tools (${DEVELOPER_TOOLS_SHORTCUT})`;

  return (
    <>
      <span class={styles.trigger}>
        <IconButton
          icon="wrench"
          variant="filled"
          class={styles.button}
          aria-label="Developer tools"
          aria-keyshortcuts={DEVELOPER_TOOLS_SHORTCUT}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={panelId}
          ref={buttonRef}
          onClick={() => {
            returnFocusRef.current = buttonRef.current;
            setOpen(true);
          }}
        />
        <span class={styles.tooltip} aria-hidden="true">
          {label}
        </span>
      </span>
      {/* Always in the page (hidden while closed, so it can slide in and out); in the body, so
          it sits above the details panel rather than inside the map's controls. */}
      {createPortal(
        <DeveloperToolsPanel
          {...props}
          id={panelId}
          open={open}
          modal={!sideBySide}
          onClose={close}
        />,
        document.body,
      )}
    </>
  );
}
