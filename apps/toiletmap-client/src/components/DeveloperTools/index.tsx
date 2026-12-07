import type L from "leaflet";
import { createPortal } from "preact/compat";
import { useEffect, useState } from "preact/hooks";
import { IconButton } from "toiletmap-design-system";
import type { DeveloperInfo } from "../../utils/developerControls";
import styles from "./DeveloperTools.module.css";
import DeveloperToolsPanel, { type MapDataSummary } from "./DeveloperToolsPanel";
import { DEVELOPER_TOOLS_SHORTCUT, isDeveloperToolsShortcut } from "./stats";

export interface DeveloperToolsProps {
  /** The map, once Leaflet has created it. */
  map: L.Map | null;
  /** What the map has loaded (from useMapData), and its "sync now". */
  mapData: MapDataSummary;
  /** The page's ENVIRONMENT (LooMap's prop), used when the page sent no `developer` data. */
  environment: string;
  /** From the server-rendered page (developerInfo). */
  developer?: DeveloperInfo;
  /** The page's guess at whether this person's changes go live (see utils/permissions). */
  canWriteDirectly: boolean;
}

/**
 * The one way into the developer tools: a wrench button beside the map's search bar, and
 * Shift+D anywhere on the page outside a text field. LooMap loads this module only where
 * showDeveloperControls allows (never in production), so neither exists there.
 */
export default function DeveloperTools(props: DeveloperToolsProps) {
  const [open, setOpen] = useState(false);
  const panelId = "developer-tools";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isDeveloperToolsShortcut(event)) return;
      // Another dialog (a confirmation, the add form's review) is in charge of the keyboard.
      const otherModal = Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
        (el) => el.id !== panelId,
      );
      if (otherModal) return;
      event.preventDefault();
      setOpen((was) => !was);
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
          onClick={() => setOpen(true)}
        />
        <span class={styles.tooltip} aria-hidden="true">
          {label}
        </span>
      </span>
      {/* Always in the page (hidden while closed, so it can slide in and out); in the body, so
          it sits above the details panel rather than inside the map's controls. */}
      {createPortal(
        <DeveloperToolsPanel {...props} id={panelId} open={open} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </>
  );
}
