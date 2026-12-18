import { REPORT_DETAILS_MAX_LENGTH } from "@toiletmap/api-contract/limits";
import { londonClock } from "@toiletmap/opening-hours";
import type { JSX } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import {
  Badge,
  Button,
  Center,
  ConfirmDialog,
  Icon,
  Notice,
  TextArea,
  toast,
} from "toiletmap-design-system";
import type { LooDetail } from "../../api/loos";
import {
  type ChangeOutcome,
  type PendingChange,
  readPendingChange,
  rememberPendingChange,
  restoreLoo,
  verifyLoo,
} from "../../api/reports";
import { queuedExplanation, WRITE_MESSAGES } from "../../api/writes";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { loginHref } from "../../utils/returnTo";
import { CONTRIBUTIONS_PATH } from "../../utils/siteNav";
import type { LatLng } from "../LooForm/geometry";
import { type BasicToilet, isBasicToilet } from "../LooMap/selection";
import type { PanelLayout } from "../LooMap/viewport";
import { BasicDetails } from "./BasicDetails";
import {
  directionsUrl,
  distanceText,
  freshnessLine,
  getFeatures,
  REMOVED_MESSAGE,
  removalSummary,
  UNNAMED_TOILET,
} from "./format";
import { type PanelState, SHORT_MEDIA_QUERY, useLayoutReporter, usePanelMode } from "./layout";
import { DirectionsButton, PanelBody, type PanelFrame } from "./PanelBody";
import { Features, FeeAndNotes, OpeningHours } from "./ToiletDetails";
import styles from "./ToiletDetailsPanel.module.css";

export { REMOVED_MESSAGE, removalSummary, UNNAMED_TOILET } from "./format";

export const PENDING_MESSAGE = "You suggested a change to this toilet — it's awaiting review.";
/** After {@link PENDING_MESSAGE}, for a signed-in visitor. */
export const SEE_CONTRIBUTIONS_LABEL = "See your contributions";
export const RESTORED_MESSAGE = "Thanks — it's back on the map.";
export const RESTORE_QUEUED_MESSAGE = "Thanks — a moderator will review your request.";
/** The restore button, for someone whose restore a moderator checks first. */
export const RESTORE_BUTTON_LABEL = "It's still here — ask to restore";
/** The restore button, for someone whose restore goes live straight away. */
export const RESTORE_NOW_BUTTON_LABEL = "It's still here — restore it";
/** In place of the restore button, for someone who must sign in to restore (a link to sign in). */
export const RESTORE_SIGN_IN_LABEL = "It's still here — sign in to restore it";
/** The toast once "Yes" (the information is correct) has been sent. */
export const VERIFIED_MESSAGE = "Thanks!";
/** How long "Yes" shows a tick once sent (it ignores another press meanwhile). */
export const VERIFIED_TICK_MS = 3000;
/** The verify button's accessible name; it reads "Yes" after "Is this information correct?". */
export const VERIFY_LABEL = "Yes, this information is correct";
export const VERIFY_QUESTION = "Is this information correct?";
/** Editing is paused, as one line: the panel has no room for a titled notice. */
const PAUSED_LINE = `${WRITE_MESSAGES.pausedTitle}. ${WRITE_MESSAGES.paused}`;

/** Reads (without consuming) `?restore=1` when the address bar is on this toilet's page. */
function hasRestoreParam(id: string): boolean {
  if (typeof window === "undefined") return false;
  const url = new URL(window.location.href);
  return (
    url.pathname === `/loos/${encodeURIComponent(id)}` && url.searchParams.get("restore") === "1"
  );
}

/** Strips `restore` from the address bar, so a reload doesn't reopen the prompt. */
function stripRestoreParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("restore")) return;
  url.searchParams.delete("restore");
  const search = url.searchParams.toString();
  history.replaceState(
    history.state,
    "",
    `${url.pathname}${search ? `?${search}` : ""}${url.hash}`,
  );
}

/** Where focus goes when the panel closes: the opener, else the map's search box. */
function focusReturnTarget(returnFocusTo: HTMLElement | null | undefined) {
  const target =
    returnFocusTo?.isConnected === true
      ? returnFocusTo
      : document.querySelector<HTMLElement>('input[type="search"]');
  target?.focus({ preventScroll: true });
}

/** What the map can ask of the open panel (see `controlRef`). */
export interface PanelControl {
  /**
   * Collapses the expanded panel, for Escape pressed outside it (on the map, or with nothing
   * focused). Returns false when it is already collapsed, so the map closes it instead.
   */
  collapse: () => boolean;
}

type RestoreState = { status: "idle" | "sending" } | { status: "done"; outcome: ChangeOutcome };

type VerifyState =
  | { status: "idle" | "sending" }
  | { status: "done"; verifiedAt: string }
  | { status: "error"; message: string };

export interface ToiletDetailsPanelProps {
  /**
   * The toilet's details, or its basic toilet (only what the map data knows: see
   * BasicDetails). The one can replace the other in place: the panel stays open as it was.
   */
  toilet: LooDetail | BasicToilet;
  onClose: () => void;
  /**
   * The map's offline / stale-data message, or the map's notice about these details (a copy
   * the server hasn't confirmed, why a basic panel has no more), repeated here while the panel
   * covers the map's own. Shown, not announced: the map's copy is the live region.
   */
  notice?: string;
  /** A basic panel's "Try again": asks for the details again. */
  onRetry?: () => void;
  /** That request is in flight. */
  retrying?: boolean;
  /**
   * The toilet is no longer on the map (deleted, or marked inactive since it was opened).
   * Shows a removed badge and hides the directions and edit actions. A toilet whose
   * `active` is false is shown as removed without this.
   */
  removed?: boolean;
  /**
   * The viewer's changes go live straight away (the server's answer when the page loaded): the
   * restore prompt then says it will be put back at once, and otherwise that a moderator will
   * check first.
   */
  canWriteDirectly?: boolean;
  /**
   * The viewer is signed out and restoring needs an account (`signInRequired` from the page's
   * loadWriteAccess): the restore button is a link to sign in, back to this toilet with the
   * restore prompt open, and the prompt itself never opens.
   */
  signInRequired?: boolean;
  /**
   * The viewer's account key from the page (`pendingAccountKey`), or null when signed out: the
   * "You suggested a change" notice shows only for the account that made the change.
   */
  pendingAccount?: string | null;
  /** The viewer's location, for the distance beside the name. */
  userLocation?: LatLng | null;
  /** Where focus returns when the panel closes; the map's search input otherwise. */
  returnFocusTo?: HTMLElement | null;
  /**
   * Called whenever the panel's size changes: what it covers of the map container (a strip
   * along the bottom), so the map can keep the selected marker clear of it.
   */
  onLayoutChange?: (layout: PanelLayout) => void;
  /** Filled with the panel's controls while it is open, so the map's Escape collapses it first. */
  controlRef?: { current: PanelControl | null };
}

/**
 * The toilet details panel, as on the original site: a white strip across the bottom of the
 * map at every screen width.
 *
 * - Expanded (how every toilet opens): a Close button that collapses it, then the details in
 *   columns that scroll inside a capped height: the name with Directions, "Is this
 *   information correct?" and the last verified or updated date; Features; Fee and Notes;
 *   Opening Hours.
 * - Collapsed: the name (with the distance), a Close button that closes it, and Directions
 *   and Details buttons.
 *
 * Escape collapses it, then closes it (inside the panel here; elsewhere on the map through
 * `controlRef`). Focus moves to the heading on open,
 * to the Close button on expanding, to Details on collapsing, and back to `returnFocusTo` (or
 * the search box) on close.
 *
 * A basic toilet shows its basic panel (BasicDetails) in the same frame, and its details
 * replace it in place when they come: open or collapsed as it was, focus kept in the panel if
 * it was there.
 *
 * Positions itself absolutely: render it directly inside the (positioned) map container.
 */
export default function ToiletDetailsPanel({
  toilet,
  onClose,
  notice,
  onRetry,
  retrying = false,
  removed = false,
  canWriteDirectly = false,
  signInRequired = false,
  pendingAccount = null,
  userLocation = null,
  returnFocusTo,
  onLayoutChange,
  controlRef,
}: ToiletDetailsPanelProps) {
  const mode = usePanelMode();
  /** A phone on its side: the collapsed panel is one row, Close at its end (CSS). */
  const short = useMediaQuery(SHORT_MEDIA_QUERY);
  const uid = useId();
  const titleId = `${uid}-title`;
  const detailsId = `${uid}-details`;
  // Every open starts expanded (the legacy toilet page's startExpanded). LooMap keys the panel
  // by toilet id, so each toilet mounts afresh.
  const [expanded, setExpanded] = useState(true);
  const panelState: PanelState = expanded ? "expanded" : "peek";
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const rootRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const detailsRef = useRef<HTMLButtonElement>(null);
  /** Where focus goes after the next expand / collapse (null: leave it). */
  const focusAfterToggle = useRef<"close" | "details" | null>(null);
  const returnFocusRef = useRef(returnFocusTo);
  returnFocusRef.current = returnFocusTo;

  const basic = isBasicToilet(toilet);
  // The basic panel and the details are separate content, so swapping one for the other
  // replaces the heading and buttons. Note now, before this render takes them off the page,
  // whether focus is in the panel, so the new heading can take it after.
  const basicRef = useRef(basic);
  const refocusRef = useRef(false);
  if (basicRef.current !== basic) {
    basicRef.current = basic;
    const active = typeof document === "undefined" ? null : document.activeElement;
    refocusRef.current = !!active && rootRef.current?.contains(active) === true;
  }

  useLayoutReporter(rootRef, mode, panelState, onLayoutChange);

  // Focus the heading on open, and hand focus back on close if it was still in the panel
  // (closed from outside: Escape on the map, Back, another marker).
  useEffect(function focusHeadingOnOpen() {
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      const root = rootRef.current;
      const active = document.activeElement;
      if (!active || active === document.body || root?.contains(active)) {
        focusReturnTarget(returnFocusRef.current);
      }
    };
  }, []);

  // The details replaced the basic panel (or the other way) with focus in it: it went with
  // the old content, so put it on the heading. Focus elsewhere is left where it is.
  useEffect(
    function keepFocusInPanelWhenContentChanges() {
      if (!refocusRef.current) return;
      refocusRef.current = false;
      headingRef.current?.focus({ preventScroll: true });
    },
    [basic],
  );

  // Expanding focuses the Close button (as the legacy panel did); collapsing from inside the
  // details focuses Details, which replaces the button that had focus.
  useEffect(
    function focusAfterExpandToggle() {
      const target = focusAfterToggle.current;
      focusAfterToggle.current = null;
      if (target === "close") closeRef.current?.focus({ preventScroll: true });
      if (target === "details") detailsRef.current?.focus({ preventScroll: true });
    },
    [expanded],
  );

  // Escape on the map (outside the panel) collapses the expanded panel before closing it.
  useEffect(
    function provideCollapseControl() {
      if (!controlRef) return;
      const control: PanelControl = {
        collapse: () => {
          if (!expandedRef.current) return false;
          // Focus moves to Details only from inside the panel or from nowhere: Escape on the
          // map leaves it on the map.
          const active = document.activeElement;
          const lost = !active || active === document.body || !active.isConnected;
          focusAfterToggle.current =
            lost || rootRef.current?.contains(active) === true ? "details" : null;
          setExpanded(false);
          return true;
        },
      };
      controlRef.current = control;
      return () => {
        if (controlRef.current === control) controlRef.current = null;
      };
    },
    [controlRef],
  );

  const expand = () => {
    focusAfterToggle.current = "close";
    setExpanded(true);
  };

  const collapse = () => {
    // Only Close and Escape inside the panel collapse it, and Close goes with the details:
    // move focus to Details. (Safari doesn't focus a clicked button, so don't check where
    // focus is now.)
    focusAfterToggle.current = "details";
    setExpanded(false);
  };

  const close = () => {
    focusReturnTarget(returnFocusRef.current);
    onClose();
  };

  /** Escape: collapse the details first, then close (legacy behaviour). */
  const onKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    // Scoped to the panel: the map's own Escape handler would close it outright.
    event.stopPropagation();
    if (expanded) collapse();
    else close();
  };

  const backToTop = () => {
    scrollRef.current?.scrollTo?.({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  };

  const frame: PanelFrame = {
    expanded,
    short,
    titleId,
    detailsId,
    headingRef,
    closeRef,
    detailsRef,
    scrollRef,
    expand,
    collapse,
    close,
    backToTop,
  };

  return (
    <section
      ref={rootRef}
      className={`toilet-panel ${styles.panel}`}
      aria-labelledby={titleId}
      data-state={panelState}
      onKeyDown={onKeyDown}
    >
      {isBasicToilet(toilet) ? (
        <BasicDetails
          frame={frame}
          toilet={toilet}
          notice={notice}
          onRetry={onRetry}
          retrying={retrying}
          userLocation={userLocation}
        />
      ) : (
        <FullDetails
          frame={frame}
          toilet={toilet}
          notice={notice}
          removed={removed}
          canWriteDirectly={canWriteDirectly}
          signInRequired={signInRequired}
          pendingAccount={pendingAccount}
          userLocation={userLocation}
        />
      )}
    </section>
  );
}

interface FullDetailsProps {
  frame: PanelFrame;
  toilet: LooDetail;
  notice?: string;
  removed: boolean;
  canWriteDirectly: boolean;
  signInRequired: boolean;
  pendingAccount: string | null;
  userLocation: LatLng | null;
}

/** A toilet's details in the panel, with its verify, edit, report and restore actions. */
function FullDetails({
  frame,
  toilet,
  notice,
  removed,
  canWriteDirectly,
  signInRequired,
  pendingAccount,
  userLocation,
}: FullDetailsProps) {
  const uid = useId();
  const { titleId, backToTop } = frame;
  const today = londonClock(new Date()).dayIndex;

  /** The toilet as changed by an action in this panel (a restore), until the prop changes. */
  const [local, setLocal] = useState<{ base: LooDetail; value: LooDetail } | null>(null);
  const [verify, setVerify] = useState<VerifyState>({ status: "idle" });
  const [restore, setRestore] = useState<RestoreState>({ status: "idle" });
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreDetails, setRestoreDetails] = useState("");
  const readPending = () =>
    readPendingChange(toilet.id, pendingAccount, { updatedAt: toilet.updatedAt });
  const [pending, setPending] = useState<PendingChange | null>(readPending);
  const restoreResultRef = useRef<HTMLDivElement>(null);
  const verifyButtonRef = useRef<HTMLButtonElement>(null);
  /** "Yes" shows a tick for VERIFIED_TICK_MS once sent: the timer that takes it away. */
  const [verifiedTick, setVerifiedTick] = useState(false);
  const tickTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restoreActionRef = useRef<HTMLDivElement>(null);

  const override = local && local.base === toilet ? local.value : null;
  const current: LooDetail = override ?? toilet;
  const isRemoved = override ? override.active === false : removed || current.active === false;
  /** We have the removed record itself, so it can be restored from here (or after signing in). */
  const canRestore = isRemoved && current.active === false;
  /** Signing in comes back here with the restore prompt open (`?restore=1`). */
  const restoreSignInHref = loginHref(`/loos/${encodeURIComponent(toilet.id)}?restore=1`);
  const summary = canRestore ? removalSummary(current) : null;
  const duplicateOf =
    isRemoved && typeof current.duplicateOf === "string" && current.duplicateOf
      ? current.duplicateOf
      : null;

  const looHref = `/loos/${encodeURIComponent(toilet.id)}`;
  const editHref = `${looHref}/edit`;
  const directionsHref = current.location && !isRemoved ? directionsUrl(current.location) : null;

  // `?restore=1` (e.g. from the add form's "Is it back? Restore it") opens the restore prompt.
  useEffect(function openRestorePromptFromLink() {
    if (!hasRestoreParam(toilet.id)) return;
    stripRestoreParam();
    // Signed out, while restoring needs an account: the sign-in link stays in its place.
    if (canRestore && !signInRequired) setRestoreOpen(true);
  }, []);

  useEffect(
    function focusRestoreResult() {
      if (restore.status === "done") restoreResultRef.current?.focus();
    },
    [restore.status],
  );

  // "Yes" is disabled while it sends, which can drop keyboard focus: put it back on the button
  // once the answer is in.
  useEffect(
    function keepFocusOnYes() {
      if (verify.status !== "done" && verify.status !== "error") return;
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) {
        verifyButtonRef.current?.focus({ preventScroll: true });
      }
    },
    [verify.status],
  );

  // Fresher detail can arrive while the panel is open: a change written since the suggestion
  // was sent means it is no longer waiting.
  useEffect(
    function rereadPendingOnUpdate() {
      setPending(readPending());
    },
    [toilet.id, toilet.updatedAt],
  );

  // The panel is remounted for each toilet, so this also clears it when the selection changes.
  useEffect(function clearVerifiedTick() {
    return () => clearTimeout(tickTimerRef.current);
  }, []);

  const onVerify = async () => {
    // Sending, or just sent (the tick): a second press sends nothing.
    if (verify.status === "sending" || verifiedTick) return;
    setVerify({ status: "sending" });
    const result = await verifyLoo(toilet.id);
    if (result.kind === "verified") {
      setVerify({ status: "done", verifiedAt: result.verifiedAt ?? new Date().toISOString() });
      // The thanks is a toast at the top of the map (LooMap's region), as a save's is; the
      // block stays as it is, so nothing moves under the pointer that pressed "Yes".
      toast.show({
        id: "verified",
        tone: "success",
        message: VERIFIED_MESSAGE,
        dismissLabel: "Dismiss message",
      });
      setVerifiedTick(true);
      clearTimeout(tickTimerRef.current);
      tickTimerRef.current = setTimeout(() => setVerifiedTick(false), VERIFIED_TICK_MS);
    } else if (result.kind === "removed") {
      setVerify({ status: "error", message: `${REMOVED_MESSAGE}.` });
    } else if (result.kind === "notFound") {
      setVerify({ status: "error", message: "We couldn't find this toilet any more." });
    } else if (result.kind === "rateLimited") {
      // Its own wording: "Yes" is a tap, not something sent.
      setVerify({
        status: "error",
        message: "You've done that a lot in a short time. Please try again later.",
      });
    } else if (result.kind === "paused") {
      setVerify({ status: "error", message: PAUSED_LINE });
    } else {
      setVerify({ status: "error", message: result.message });
    }
  };

  /** The restore dialog's confirm: busy until the request settles, then closed. */
  const onRestore = async () => {
    if (restore.status === "sending") return;
    setRestore({ status: "sending" });
    const result = await restoreLoo(toilet.id, {
      details: canWriteDirectly ? undefined : restoreDetails,
      baseUpdatedAt: current.updatedAt,
      // Told it goes back at once: a session that has ended since the page loaded isn't sent.
      signedInAtLoad: canWriteDirectly,
    });
    if (result.kind === "applied") {
      setLocal({ base: toilet, value: { ...current, ...result.loo } });
    } else if (result.kind === "queued") {
      rememberPendingChange(toilet.id, "restore", result.pendingId, pendingAccount);
      setPending(readPending());
    }
    // Done (or nothing to do): close the dialog and say so in the panel. A failure keeps it
    // open with the error, so it can be tried again.
    if (result.kind === "applied" || result.kind === "queued" || result.kind === "notRemoved") {
      setRestoreOpen(false);
    }
    setRestore({ status: "done", outcome: result });
  };

  const openRestore = () => setRestoreOpen(true);

  const cancelRestore = () => {
    setRestoreOpen(false);
    setRestore({ status: "idle" });
    // The prompt's trigger comes back on the next render.
    requestAnimationFrame(() => restoreActionRef.current?.querySelector("button")?.focus());
  };

  const restoreSucceeded =
    restore.status === "done" &&
    (restore.outcome.kind === "applied" || restore.outcome.kind === "queued");

  const showPending =
    !!pending && !(restore.status === "done" && restore.outcome.kind === "queued");

  const restoreResult = (() => {
    if (restore.status !== "done") return null;
    const r = restore.outcome;
    const line = (tone: "success" | "info" | "warning" | "error", body: JSX.Element | string) => (
      <Notice tone={tone} size="compact" announce="off">
        {body}
      </Notice>
    );
    switch (r.kind) {
      case "applied":
        return line("success", RESTORED_MESSAGE);
      case "queued":
        // Told it would go back at once: say why a moderator checks it instead.
        return canWriteDirectly
          ? line("info", queuedExplanation(r.reason, "restore"))
          : line("success", RESTORE_QUEUED_MESSAGE);
      case "notRemoved":
        return line("info", "It's already back on the map.");
      case "conflict":
        return line(
          "warning",
          <>
            Someone else changed this toilet since you opened it.{" "}
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => window.location.reload()}
            >
              Reload
            </button>{" "}
            to see the latest version.
          </>,
        );
      case "notFound":
        return line("error", "We couldn't find this toilet — it may have been deleted.");
      case "auth":
        // Never signed in on this page (no account key), and contributing needs an account now.
        return r.signInRequired && !pendingAccount
          ? line(
              "error",
              <>
                {WRITE_MESSAGES.signInRequired}. <a href={restoreSignInHref}>Sign in</a> to restore
                it.
              </>,
            )
          : line(
              "error",
              <>
                {WRITE_MESSAGES.signInExpired}. <a href={restoreSignInHref}>Sign in again</a> to
                restore it.
              </>,
            );
      case "rateLimited":
        return line("error", WRITE_MESSAGES.rateLimited);
      case "paused":
        return line("warning", PAUSED_LINE);
      case "error":
        return line("error", r.message);
      default:
        return null;
    }
  })();

  /** The result in the panel once the dialog has closed; while it is open, in the dialog. */
  const panelRestoreResult = restoreOpen ? null : restoreResult;

  /** Messages for this toilet, where the legacy panel showed its success banner. */
  const notices =
    notice || showPending || panelRestoreResult ? (
      <div className={styles.notices}>
        {panelRestoreResult && (
          // The focus target after a restore, and the live region that announces its result.
          <div ref={restoreResultRef} tabIndex={-1} role="status" className={styles.focusTarget}>
            {panelRestoreResult}
          </div>
        )}
        {showPending && (
          <Notice tone="info" size="compact">
            {PENDING_MESSAGE}
            {/* Signed in: the change is listed on their contributions page. */}
            {pendingAccount && (
              <>
                {" "}
                <a href={CONTRIBUTIONS_PATH}>{SEE_CONTRIBUTIONS_LABEL}</a>
              </>
            )}
          </Notice>
        )}
        {notice && (
          // The map's own copy is the live region; this one is only shown.
          <div aria-hidden="true">
            <Notice tone="warning" size="compact" announce="off">
              {notice}
            </Notice>
          </div>
        )}
      </div>
    ) : null;

  const name = current.name?.trim() || UNNAMED_TOILET;
  const distance = isRemoved ? null : distanceText(userLocation, current.location);

  const removalBadge = isRemoved ? (
    <Badge tone="error" role="status" class={styles.removalBadge}>
      {summary ?? `${REMOVED_MESSAGE}.`}
    </Badge>
  ) : null;

  const duplicateLink = duplicateOf ? (
    <p className={styles.small}>
      <a href={`/loos/${encodeURIComponent(duplicateOf)}`}>See the toilet it duplicates</a>
    </p>
  ) : null;

  const directions = directionsHref ? <DirectionsButton href={directionsHref} /> : null;

  const restoreAction =
    canRestore && signInRequired ? (
      <div className={styles.restoreAction}>
        <Button variant="primary" href={restoreSignInHref}>
          {RESTORE_SIGN_IN_LABEL}
        </Button>
      </div>
    ) : canRestore && !restoreOpen && !restoreSucceeded ? (
      <div className={styles.restoreAction} ref={restoreActionRef}>
        <Button type="button" variant="primary" onClick={openRestore}>
          {canWriteDirectly ? RESTORE_NOW_BUTTON_LABEL : RESTORE_BUTTON_LABEL}
        </Button>
      </div>
    ) : null;

  const verifiedAt = verify.status === "done" ? verify.verifiedAt : current.verifiedAt;
  // "Report a problem" shares the line, so the heading column fits in its 350px as the
  // original's did.
  const lastChecked = (
    <p>
      <span>{freshnessLine(verifiedAt, current.updatedAt)}</span>
      {!isRemoved && (
        <>
          <span aria-hidden="true"> · </span>
          <a href={`${looHref}/remove`}>Report a problem</a>
        </>
      )}
    </p>
  );

  // The spinner while "Yes" sends, then the tick in the same place.
  const verifyIcon =
    verify.status === "sending" ? (
      <Icon icon="spinner" spin />
    ) : verifiedTick ? (
      <Icon icon="check" />
    ) : null;

  const verifyFragment = isRemoved ? null : (
    <>
      <p>{VERIFY_QUESTION}</p>
      {/* An error, under the question and above the button that caused it, stays until the
          next try. The live region stays on the page; the error is a compact DS Notice in it. */}
      <div role="status" className={styles.verifyStatus}>
        {verify.status === "error" && (
          <Notice tone="error" size="compact" announce="off">
            {verify.message}
          </Notice>
        )}
      </div>
      <div className={styles.verifyButtons}>
        <Button
          ref={verifyButtonRef}
          type="button"
          variant="primary"
          aria-label={VERIFY_LABEL}
          onClick={onVerify}
          disabled={verify.status === "sending"}
          aria-busy={verify.status === "sending"}
          class={verifyIcon ? undefined : styles.yesWithoutIcon}
        >
          <span>Yes</span>
          {verifyIcon}
        </Button>
        <p className={styles.no}>
          No?
          <Button href={editHref} variant="secondary">
            <Icon icon="pen-to-square" size="small" />
            <span>Edit</span>
          </Button>
        </p>
      </div>
    </>
  );

  const restoreName = current.name?.trim() || "this toilet";
  const restoreDialog =
    canRestore && !signInRequired ? (
      <ConfirmDialog
        open={restoreOpen}
        class={styles.dialog}
        title="Is it still here?"
        initialFocus="title"
        confirmLabel="Restore it"
        busyLabel="Sending…"
        onConfirm={onRestore}
        onCancel={cancelRestore}
        extra={
          <>
            {restoreResult && (
              <div role="alert" className={styles.restoreField}>
                {restoreResult}
              </div>
            )}
            {/* A signed-in user's restore is applied straight away and the server ignores its
              details. Known trade-off: a blocked user (or a session that expired after render)
              looks signed in here, so their restore is queued with no note; the result then
              says why a moderator checks it. */}
            {!canWriteDirectly && (
              <div className={styles.restoreField}>
                <label htmlFor={`${uid}-restore-details`} className={styles.restoreLabel}>
                  Anything we should know? (optional)
                </label>
                <TextArea
                  id={`${uid}-restore-details`}
                  class={styles.restoreTextarea}
                  rows={3}
                  maxLength={REPORT_DETAILS_MAX_LENGTH}
                  value={restoreDetails}
                  onInput={(e) => setRestoreDetails((e.currentTarget as HTMLTextAreaElement).value)}
                />
              </div>
            )}
          </>
        }
      >
        <p className={styles.restoreText}>
          {canWriteDirectly
            ? `If ${restoreName} is still here and open to the public, it will go back on the map straight away.`
            : `If ${restoreName} is still here and open to the public, tell us and a moderator will check before it goes back on the map.`}
        </p>
      </ConfirmDialog>
    ) : null;

  return (
    <>
      <Center gutter>
        <PanelBody
          frame={frame}
          name={name}
          distance={distance}
          notices={notices}
          badge={removalBadge}
          aside={duplicateLink}
          actions={
            <>
              {directions}
              {restoreAction}
            </>
          }
          more={
            <>
              {verifyFragment}
              {lastChecked}
            </>
          }
          columns={
            <>
              {/* A removed toilet keeps the four columns too (empty but for any notes), so its
                  heading column is no wider than any other toilet's. */}
              {isRemoved ? (
                <div className={styles.placeholder} />
              ) : (
                <Features features={getFeatures(current)} />
              )}
              <FeeAndNotes toilet={current} showFee={!isRemoved} />
              {isRemoved ? (
                <div className={styles.placeholder} />
              ) : (
                <OpeningHours
                  hours={current.openingTimes}
                  today={today}
                  editHref={editHref}
                  titleId={titleId}
                  onBackToTop={backToTop}
                />
              )}
            </>
          }
        />
      </Center>
      {restoreDialog}
    </>
  );
}
