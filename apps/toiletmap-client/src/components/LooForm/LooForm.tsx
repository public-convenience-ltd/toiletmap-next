import "leaflet/dist/leaflet.css";
import { validateOpeningTimes } from "@toiletmap/opening-hours";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  Button,
  ConfirmDialog,
  InputField,
  Notice,
  OpeningHoursInput,
  TextArea,
  TriStateToggle,
  type TriStateValue,
} from "toiletmap-design-system";
import { fieldErrorsFromIssues } from "../../api/issues";
import type { LooDetail } from "../../api/loos";
import { applyWriteLocally, readPendingChange, rememberPendingChange } from "../../api/reports";
import { queuedExplanation, readJson, sendWrite, WRITE_MESSAGES } from "../../api/writes";
import { useSoftKeyboardOpen } from "../../hooks/useSoftKeyboardOpen";
import { currentPath, loginHref } from "../../utils/returnTo";
import { CONTRIBUTIONS_PATH, sessionEndedSinceLoad } from "../../utils/siteNav";
import { type MapView, mapViewFromSearch } from "../LooMap/mapView";
import { describeChanges } from "../ReviewChanges/describeChanges";
import ReviewChanges from "../ReviewChanges/ReviewChanges";
import {
  applyDraft,
  clearDraft,
  draftKey,
  draftWithUnresolvedConflicts,
  loadDraft,
  saveDraft,
  type UnresolvedDraftConflicts,
} from "./draft";
import { distanceMeters, isValidLatLng, type LatLng } from "./geometry";
import LocationPicker, {
  type LocationPickerHandle,
  type PendingLocation,
  type PickerIssue,
  type PickerResolution,
} from "./LocationPicker";
import { BIG_MOVE_ACTION, JUMP_ACTION } from "./LocationPicker/line";
import { describeMove } from "./LocationPicker/move";
import styles from "./LooForm.module.css";
import {
  buildLooPatch,
  changedFormFields,
  conflictingFields,
  FIELD_LABELS,
  formStateFromLoo,
  type LooFormField,
  type LooFormMode,
  type LooFormState,
  rebaseOnCurrent,
  type TriStateField,
} from "./payload";
import { interpretSaveResponse } from "./saveResponse";

export interface LooFormProps {
  mode: LooFormMode;
  initialData?: LooDetail | null;
  looId?: string;
  isAuthenticated: boolean;
  /**
   * The user's saves go live straight away, as the server answered when the page loaded
   * (src/server/writeAccess.ts; anonymous suggestions are checked by a moderator). Only used
   * for the copy: the server decides on every save, and one it queues instead says why on the
   * queued screen.
   */
  canWriteDirectly?: boolean;
  /**
   * Not `canWriteDirectly` because moderators are checking every change at the moment (the
   * server's queue mode): the form says so before saving, rather than only that a moderator
   * will check.
   */
  queueMode?: boolean;
  /**
   * A move of more than `BIG_MOVE_METERS` goes live too, as the server answered when the page
   * loaded (`largeMovesDirect` in src/server/writeAccess.ts). Otherwise the server queues such a
   * move for a moderator even when the rest of the user's changes go live.
   */
  largeMovesDirect?: boolean;
  /**
   * The viewer's account key from the page (`pendingAccountKey`), or null when signed out: the
   * "You already have a change … waiting" notice shows only for the account that made it.
   */
  pendingAccount?: string | null;
  /** Where the add picker opens (from `?lat&lng&zoom`). The picker falls back to the URL itself. */
  initialView?: MapView | null;
  /**
   * Save straight away instead of showing the "Check your changes" sheet. Only honoured for
   * signed-in users: anonymous suggestions are always reviewed first.
   */
  skipReview?: boolean;
}

type FormErrors = Partial<Record<LooFormField, string>>;

type SubmitError =
  | { kind: "message"; message: string; details?: string[] }
  | { kind: "auth" }
  | { kind: "notFound" }
  | { kind: "paused" }
  | { kind: "conflict"; current: LooDetail; fields: LooFormField[] };

/**
 * Where the save flow is. One at a time: each step replaces the last, so a sheet or dialog
 * closes by moving on.
 */
type SaveStatus =
  | { kind: "editing" }
  /** Save is waiting for the picker to settle (a duplicate check can take a moment). */
  | { kind: "resolving" }
  /**
   * "Is the pin on the toilet?": a new toilet's pin isn't placed (`accuracy`: it is at a rough
   * "Use my location" fix, in metres; otherwise the map was never moved).
   */
  | { kind: "pinCheck"; accuracy?: number }
  /** The "Check your changes" sheet is open. */
  | { kind: "reviewing" }
  | { kind: "submitting" }
  /** The save succeeded and the page is navigating away. */
  | { kind: "saved" }
  /**
   * Terminal outcome that replaces the form: queued for moderation, or nothing needed changing.
   * `explanation`: why a save the form said would go live was queued (null otherwise).
   */
  | { kind: "done"; outcome: "queued" | "unchanged"; explanation: string | null };

const EDITING: SaveStatus = { kind: "editing" };

const CONFLICT_MESSAGE = "This toilet was changed by someone else while you were editing.";

export const MESSAGES = {
  nameRequired: "Enter a name for the toilet.",
  locationRequired: "Show where the toilet is on the map.",
  locationInvalid: "The location isn't valid. Move the pin again.",
  /** A move of more than 50 m is never kept without "Use this location". */
  locationBigMove: BIG_MOVE_ACTION,
  /** Editing: a search, "Use my location" or typed coordinates moved the pin. */
  locationJump: JUMP_ACTION,
  locationZoom: "Zoom in to place the pin.",
  /** The picker's "Is it the same toilet?" question is still open. */
  locationDuplicate: (name: string) => `Tell us if this is the same toilet as ${name}.`,
} as const;

/** The error summary's message for what stops the picker keeping the pin. */
const locationIssueMessage = (resolution: { issue: PickerIssue; name?: string }): string => {
  switch (resolution.issue) {
    case "zoom":
      return MESSAGES.locationZoom;
    case "bigMove":
      return MESSAGES.locationBigMove;
    case "jump":
      return MESSAGES.locationJump;
    case "duplicate":
      return MESSAGES.locationDuplicate(resolution.name ?? "the toilet nearby");
  }
};

export const LIVE_STRAIGHT_AWAY = "Your change will go live straight away.";
export const MODERATOR_WILL_CHECK = "A moderator will check your change before it appears.";
/** The add form's version of LIVE_STRAIGHT_AWAY: there is no "change", it's a new toilet. */
export const ADDED_STRAIGHT_AWAY = "The toilet will go on the map straight away.";
/** The add form's version of MODERATOR_WILL_CHECK. */
export const ADD_MODERATOR_WILL_CHECK =
  "A moderator will check the new toilet before it appears on the map.";
/**
 * Offered to a signed-out visitor beside MODERATOR_WILL_CHECK (and the add form's version), and
 * on the queued screen. "Usually": a signed-out page can't know whether a signed-in save would
 * go live (queue mode, a blocked account, a move over 50 m or the daily cap queue it; see
 * docs/write-safety.md), so it promises no more than LIVE_STRAIGHT_AWAY does when known.
 */
export const SIGN_IN_TO_GO_LIVE = "Sign in and your changes will usually go live straight away";
export const SIGN_IN_TO_ADD_LIVE =
  "Sign in and the toilets you add will usually go on the map straight away";
export const SIGN_IN_NEXT_TIME = "Sign in and your next changes will usually go live straight away";
/**
 * Editing a toilet this visitor already has a change waiting on: each queued edit is its own
 * pending change against the live toilet, and the form loads the live toilet.
 */
const PENDING_SUGGESTION_TITLE = "You have a change to this toilet waiting for review";
const PENDING_SUGGESTION_BODY = "This form shows the toilet as it is on the map now.";
/** Added to PENDING_SUGGESTION_BODY only when this save is checked by a moderator too. */
const PENDING_SUGGESTION_REVIEWED = "Anything you send is reviewed separately.";
/** Added to the queued screen when an earlier change of theirs to this toilet is still waiting. */
export const EARLIER_CHANGE_WAITING =
  "Your earlier change to this toilet is still waiting too; a moderator will check each one.";
/** Read out with the disabled "No changes to save" button on the edit form. */
export const NO_CHANGES_HINT = "Change any answer to save.";
/** The id of the line beside the Save button that says what saving will do. */
const SAVE_NOTICE_ID = "save-notice";

/**
 * Two `?lat&lng` spots (or a pin and a spot) closer than this are the same place: a restored
 * add-form pin is only dropped for a page opened at a different spot from the draft's.
 */
const REQUESTED_VIEW_TOLERANCE_METERS = 1;

/** Form fields in the order the questions are asked (and errors are listed). */
const FIELD_ORDER: LooFormField[] = [
  "name",
  "location",
  "women",
  "men",
  "accessible",
  "radar",
  "babyChange",
  "children",
  "allGender",
  "urinalOnly",
  "automatic",
  "noPayment",
  "paymentDetails",
  "openingTimes",
  "notes",
];

/**
 * Deep links into the form (used by "Report a problem" and the details panel), and the field
 * each one focuses: `/loos/:id/edit#hours`, `#notes`, `#location`.
 */
const SECTION_ANCHORS = {
  location: "location",
  hours: "openingTimes",
  notes: "notes",
} as const satisfies Record<string, LooFormField>;

/** The element the error summary links to for each field. */
const fieldId = (field: LooFormField): string => `field-${field}`;

/** A click the browser opens in a new tab or window (or not at all): the form stays open. */
const opensElsewhere = (e: MouseEvent) =>
  e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

/**
 * Focus a field from the error summary: the control a widget marks as its first invalid one
 * (`data-first-invalid-for`, e.g. the opening-hours time input, which sits outside the group
 * carrying the id), else the invalid control inside the field, else the button the message
 * refers to (the picker's “Use this location”), else the element itself or the first control
 * inside it.
 */
const focusField = (id: string, scroll = true) => {
  const target = document.getElementById(id);
  if (!target) return;
  const invalid =
    document.querySelector<HTMLElement>(
      `[data-first-invalid-for="${CSS.escape(id)}"]:not([disabled])`,
    ) ?? target.querySelector<HTMLElement>('[aria-invalid="true"]:not([disabled])');
  const confirm = target.querySelector<HTMLElement>('[data-focus="confirm"]:not([disabled])');
  const focusable =
    invalid ??
    confirm ??
    (target.matches("input, textarea, select, button, [tabindex]")
      ? target
      : target.querySelector<HTMLElement>(
          "input:not([disabled]), textarea, select, button:not([disabled]), [tabindex]",
        ));
  (focusable ?? target).focus(scroll ? undefined : { preventScroll: true });
  if (scroll) target.scrollIntoView?.({ block: "center" });
};

interface QuestionProps {
  number: number;
  id: string;
  /** Deep-link target, e.g. `/loos/:id/edit#hours`. */
  anchor?: string;
  title: string;
  /** Make the title the label of this control (single-question cards). */
  titleFor?: string;
  hint?: string;
  children: ComponentChildren;
}

function Question({ number, id, anchor, title, titleFor, hint, children }: QuestionProps) {
  const titleId = `${id}-title`;
  return (
    <section id={anchor} class={styles.card} aria-labelledby={titleId}>
      <h2 class={styles.cardTitle} id={titleId}>
        <span class={styles.cardNumber} aria-hidden="true">
          {number}
        </span>
        {titleFor ? <label for={titleFor}>{title}</label> : <span>{title}</span>}
      </h2>
      {hint && (
        <p class={styles.hint} id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {children}
    </section>
  );
}

export default function LooForm({
  mode,
  initialData,
  looId,
  isAuthenticated,
  canWriteDirectly = false,
  queueMode = false,
  largeMovesDirect = false,
  pendingAccount = null,
  initialView,
  skipReview = false,
}: LooFormProps) {
  const storageKey = draftKey(mode === "edit" ? looId : null);
  const trusted = isAuthenticated && canWriteDirectly;
  /**
   * The user's changes go live, but a moderator checks a move over `BIG_MOVE_METERS` on its own.
   * The one place the form decides it: the save line, the review sheet, the line under the map
   * and the queued screen all follow it, so they cannot disagree.
   */
  const bigMovesChecked = trusted && !largeMovesDirect;

  // Restore an unsaved draft from this tab (if any) on top of the record as it is now.
  const [start] = useState(() => {
    const initial = initialData ?? null;
    const initialForm = formStateFromLoo(initial, mode);
    const draft = loadDraft(storageKey);
    // A new toilet opened at an explicit spot (`?lat&lng`, e.g. "Add as a new toilet instead"
    // or a long-press on the map) goes there, not to an old draft's pin — unless the draft was
    // started from that same spot (e.g. coming back from signing in), when the pin is the user's.
    const requested =
      mode === "add"
        ? (initialView ??
          (typeof window === "undefined" ? null : mapViewFromSearch(window.location.search ?? "")))
        : null;
    const pin = draft?.form.location;
    const near = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
      distanceMeters(a, b) <= REQUESTED_VIEW_TOLERANCE_METERS;
    const sameRequest =
      !!requested && !!draft?.requestedView && near(draft.requestedView, requested);
    const skip =
      requested && pin && !near(pin, requested) && !sameRequest
        ? (["location"] as LooFormField[])
        : [];
    const restored = draft
      ? applyDraft(draft, initialForm, {
          currentUpdatedAt: typeof initial?.updatedAt === "string" ? initial.updatedAt : null,
          skip,
        })
      : null;
    if (draft && !restored) clearDraft(storageKey);
    return {
      initial,
      initialForm,
      // A separate copy, so editing the form can never mutate the baseline.
      form: restored?.form ?? formStateFromLoo(initial, mode),
      restored: restored !== null,
      conflicts: restored?.conflicts ?? [],
      draftValues: restored?.draftValues ?? {},
      draftBase:
        restored && draft ? { form: draft.initialForm, updatedAt: draft.baseUpdatedAt } : null,
      pinSkipped: restored?.skipped.includes("location") ?? false,
      // Kept in the draft: the page's own `?lat&lng`, else the one the restored draft began at.
      requestedView: requested
        ? { lat: requested.lat, lng: requested.lng }
        : restored
          ? (draft?.requestedView ?? null)
          : null,
    };
  });

  // Baseline the user is editing against. Replaced when rebasing after a conflict.
  const [base, setBase] = useState({ initial: start.initial, initialForm: start.initialForm });
  const [form, setForm] = useState<LooFormState>(start.form);
  const [draftRestored, setDraftRestored] = useState(start.restored);
  /** Restored-draft fields someone else changed since: their value is shown, the user's kept here. */
  const [draftConflicts, setDraftConflicts] = useState<UnresolvedDraftConflicts | null>(
    start.conflicts.length > 0 && start.draftBase
      ? {
          fields: start.conflicts,
          values: start.draftValues,
          baseForm: start.draftBase.form,
          baseUpdatedAt: start.draftBase.updatedAt,
        }
      : null,
  );
  const [formErrors, setFormErrors] = useState<FormErrors>({});
  const [status, setStatus] = useState<SaveStatus>(EDITING);
  /** Kept apart from `status`: the error stays up while the visitor goes back to editing. */
  const [submitError, setSubmitError] = useState<SubmitError | null>(null);
  /** The discard dialog is open, and where "Discard changes" goes. */
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  /** Where the picker's pin is while it hasn't been kept yet: it counts as a change. */
  const [pendingLocation, setPendingLocation] = useState<PendingLocation | null>(null);
  /** What stops the picker keeping the pin, when the last save attempt was blocked by it. */
  const [locationIssue, setLocationIssue] = useState<PickerIssue | null>(null);
  // Remounts the controlled opening-hours widget when the baseline is replaced.
  const [baseVersion, setBaseVersion] = useState(0);
  const [pendingSuggestion] = useState(() =>
    mode === "edit" && looId
      ? readPendingChange(looId, pendingAccount, { updatedAt: initialData?.updatedAt })
      : null,
  );

  const formRef = useRef<HTMLFormElement>(null);
  const pickerRef = useRef<LocationPickerHandle | null>(null);
  /** The form as it is now, including a location the picker kept since the last render. */
  const latestFormRef = useRef(form);
  latestFormRef.current = form;
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  const alertsRef = useRef<HTMLDivElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  /** Navigation we started on purpose (save, discard, sign in): don't warn about it. */
  const allowUnloadRef = useRef(false);

  const { payload } = useMemo(
    () => buildLooPatch({ initial: base.initial, initialForm: base.initialForm, form, mode }),
    [base, form, mode],
  );
  // A move the picker hasn't kept yet still counts: "Save 1 change", and leaving warns.
  const countedForm = useMemo(
    () => (pendingLocation ? { ...form, location: pendingLocation.location } : form),
    [form, pendingLocation],
  );
  const { changedKeys } = useMemo(
    () =>
      buildLooPatch({
        initial: base.initial,
        initialForm: base.initialForm,
        form: countedForm,
        mode,
      }),
    [base, countedForm, mode],
  );
  const changedFields = useMemo(
    () => changedFormFields(base.initialForm, countedForm),
    [base.initialForm, countedForm],
  );
  // The draft keeps a pending move only if moving on would keep it anyway (never a big move,
  // a search jump or a pin with an open duplicate question), and only once its duplicate check
  // is done: a restored location isn't checked again.
  const draftPending = !!pendingLocation?.keepable && pendingLocation.checked;
  const draftForm = draftPending ? countedForm : form;
  const draftDirty = useMemo(
    () => changedFormFields(base.initialForm, draftForm).length > 0,
    [base.initialForm, draftForm],
  );
  const dirty = changedFields.length > 0;
  const changeCount = changedKeys.length;
  const canSave = mode === "add" ? dirty : changeCount > 0;
  const reviewRequired = !isAuthenticated || !skipReview;
  const requiresLocation = mode === "add" || !base.initialForm.location;
  /** A save is in flight, or has succeeded and the page is going. */
  const sending = status.kind === "submitting" || status.kind === "saved";
  /** Nothing more to keep or warn about: the save succeeded, or the outcome replaced the form. */
  const finished = status.kind === "saved" || status.kind === "done";
  // When a review is required the sheet is the only way to send, so it stays up while the
  // save runs (and says "Saved" once it has).
  const reviewOpen = reviewRequired && (status.kind === "reviewing" || sending);
  // On a phone with the keyboard up, the action bar would sit on top of the field being typed
  // in: slide it away until the keyboard goes (never with a mouse, and never mid-save).
  const keyboardOpen = useSoftKeyboardOpen(formRef);
  const actionBarHidden = keyboardOpen && !sending;

  /**
   * Store the draft. While restored-draft conflicts are unresolved, the user's own values for
   * those fields are kept in it (not the newer ones on screen), so a reload asks again.
   */
  const persistDraft = () => {
    const stored = draftWithUnresolvedConflicts(
      base.initialForm,
      draftForm,
      base.initial?.updatedAt,
      draftConflicts,
    );
    saveDraft(storageKey, stored.initialForm, stored.form, stored.baseUpdatedAt, {
      requestedView: start.requestedView,
    });
  };

  // Draft autosave: every change is kept in sessionStorage until it is saved or discarded.
  useEffect(
    function autosaveDraft() {
      if (finished) return;
      if (draftDirty || draftConflicts) persistDraft();
      else clearDraft(storageKey);
    },
    [storageKey, base, draftForm, draftDirty, draftConflicts, finished],
  );

  useEffect(
    function warnBeforeLeavingUnsaved() {
      if (!dirty || finished) return;
      const onBeforeUnload = (event: BeforeUnloadEvent) => {
        if (allowUnloadRef.current) return;
        event.preventDefault();
        // Older browsers need returnValue set to show the prompt.
        event.returnValue = "";
      };
      window.addEventListener("beforeunload", onBeforeUnload);
      return () => window.removeEventListener("beforeunload", onBeforeUnload);
    },
    [dirty, finished],
  );

  const outcome = status.kind === "done" ? status.outcome : null;
  const explanation = status.kind === "done" ? status.explanation : null;
  useEffect(
    function focusOutcome() {
      if (outcome) outcomeRef.current?.focus();
    },
    [outcome],
  );

  // The form renders after page load (client-only island), so the browser can't scroll to a
  // `#hours` / `#notes` / `#location` deep link by itself: do it once on mount.
  useEffect(function scrollToDeepLinkedSection() {
    let hash = "";
    try {
      hash = decodeURIComponent((window.location.hash ?? "").replace(/^#/, ""));
    } catch {
      return;
    }
    if (!Object.hasOwn(SECTION_ANCHORS, hash)) return;
    const field = SECTION_ANCHORS[hash as keyof typeof SECTION_ANCHORS];
    const timer = setTimeout(() => {
      document.getElementById(hash)?.scrollIntoView?.({ block: "start" });
      focusField(fieldId(field), false);
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  /** Go to `href`; `replace` takes the form out of history, so Back can't return to it. */
  const navigate = (href: string, { replace = false } = {}) => {
    allowUnloadRef.current = true;
    if (replace) window.location.replace(href);
    else window.location.href = href;
  };

  /** Leave for `href`, asking first when there are unsaved changes. */
  const leaveTo = (href: string) => {
    if (dirty) setDiscardTarget(href);
    else navigate(href);
  };

  /**
   * A plain click on a link in the form goes through `leaveTo` (so unsaved changes are asked
   * about once, by the form, not again by the browser). A modified click (new tab or window)
   * is left to the browser: the form stays open.
   */
  const followInFormLink = (href: string) => (e: MouseEvent) => {
    if (opensElsewhere(e)) return;
    e.preventDefault();
    leaveTo(href);
  };

  const clearError = (key: LooFormField) =>
    setFormErrors((fe) => (fe[key] ? { ...fe, [key]: undefined } : fe));

  const setLocation = (lat: number, lng: number) => {
    if (!isValidLatLng(lat, lng)) return;
    latestFormRef.current = { ...latestFormRef.current, location: { lat, lng } };
    setForm((f) => ({ ...f, location: { lat, lng } }));
    setLocationIssue(null);
    clearError("location");
  };

  /** An answer changed: its error is out of date. (The location goes through `setLocation`.) */
  const setField = <K extends LooFormField>(key: K, value: LooFormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    clearError(key);
  };

  const setTri = (key: TriStateField) => (value: TriStateValue) => setField(key, value);

  const focusLater = (ref: { current: HTMLElement | null }) =>
    setTimeout(() => ref.current?.focus(), 0);

  /**
   * Check `f` before saving. `picker` is what the location picker said when asked to settle:
   * a blocked pin is listed with what fixes it, and a never-moved new pin isn't an error (the
   * "Is the pin on the toilet?" question follows).
   */
  const validate = (f: LooFormState, picker: PickerResolution): boolean => {
    const errors: FormErrors = {};
    if (!f.name.trim()) errors.name = MESSAGES.nameRequired;
    if (picker.kind === "blocked") {
      errors.location = locationIssueMessage(picker);
    } else if (f.location) {
      if (!isValidLatLng(f.location.lat, f.location.lng)) {
        errors.location = MESSAGES.locationInvalid;
      }
    } else if (requiresLocation && picker.kind !== "unplaced") {
      errors.location = MESSAGES.locationRequired;
    }
    const hoursError = validateOpeningTimes(f.openingTimes);
    if (hoursError) errors.openingTimes = hoursError;
    setLocationIssue(picker.kind === "blocked" ? picker.issue : null);
    setFormErrors(errors);

    if (Object.values(errors).some(Boolean)) {
      focusLater(errorSummaryRef);
      return false;
    }
    return true;
  };

  /** A save that didn't go through: back to the form (closing the sheet), with `error` up. */
  const showSubmitError = (error: SubmitError | null, focus: { current: HTMLElement | null }) => {
    setStatus(EDITING);
    setSubmitError(error);
    focusLater(focus);
  };

  /**
   * Editing: `f` moves the toilet further than `BIG_MOVE_METERS` from its saved spot, and a
   * moderator checks that even though the rest would go live (see `bigMovesChecked`).
   */
  const moveChecked = (f: LooFormState) => {
    const saved = base.initialForm.location;
    return (
      bigMovesChecked &&
      mode === "edit" &&
      !!saved &&
      !!f.location &&
      describeMove(saved, f.location).big
    );
  };
  /** What the form says a save will do: go live straight away (see `saveNotice`). */
  const promisesLive = (f: LooFormState) => trusted && !moveChecked(f);

  const save = async (toSave: LooFormState = form) => {
    if (sending) return;
    const requestBody =
      toSave === form
        ? payload
        : buildLooPatch({
            initial: base.initial,
            initialForm: base.initialForm,
            form: toSave,
            mode,
          }).payload;
    // Signed in at page load, but the session has ended since (its cookies expire with the
    // access token): sent now, the change would be queued as anonymous. Keep the draft and ask
    // the visitor to sign in again instead.
    if (sessionEndedSinceLoad(isAuthenticated)) {
      persistDraft();
      showSubmitError({ kind: "auth" }, alertsRef);
      return;
    }
    setStatus({ kind: "submitting" });
    setSubmitError(null);

    const url = mode === "edit" && looId ? `/api/loos/${looId}` : "/api/loos";
    const method = mode === "edit" ? "PUT" : "POST";

    try {
      const res = await sendWrite(url, { method, body: requestBody, accept: false });
      const body = await readJson(res);
      const action = interpretSaveResponse(res.status, body, mode);

      switch (action.kind) {
        case "queued":
          clearDraft(storageKey);
          // The toilet's "You suggested a change" notice (ToiletDetailsPanel reads it). A new
          // toilet has no page yet, so nothing is stored for it.
          if (mode === "edit" && looId) {
            rememberPendingChange(looId, "edit", action.pendingId, pendingAccount);
          }
          setStatus({
            kind: "done",
            outcome: "queued",
            // Told it would go live: say why a moderator checks it instead.
            explanation: promisesLive(toSave)
              ? queuedExplanation(action.reason, mode === "add" ? "add" : "edit")
              : null,
          });
          return;
        case "unchanged":
          clearDraft(storageKey);
          setStatus({ kind: "done", outcome: "unchanged", explanation: null });
          return;
        case "saved":
          clearDraft(storageKey);
          setStatus({ kind: "saved" });
          await applyWriteLocally(action.id, body);
          // The map confirms it in a toast: "added" says a new toilet is on the map. Replaced,
          // not pushed: Back would otherwise restore this finished form, busy and disabled,
          // from the browser's back/forward cache.
          navigate(
            `/loos/${encodeURIComponent(action.id)}?saved=${mode === "add" ? "added" : "1"}`,
            { replace: true },
          );
          return;
        case "conflict":
          showSubmitError(
            {
              kind: "conflict",
              current: action.current,
              fields: conflictingFields({
                initialForm: base.initialForm,
                form: toSave,
                current: action.current,
              }),
            },
            alertsRef,
          );
          return;
        case "auth":
        case "notFound":
        case "paused":
          showSubmitError({ kind: action.kind }, alertsRef);
          return;
        case "rateLimited":
          showSubmitError({ kind: "message", message: WRITE_MESSAGES.rateLimited }, alertsRef);
          return;
        case "error":
          showSubmitError({ kind: "message", message: action.message }, alertsRef);
          return;
        case "invalid": {
          const mapped = fieldErrorsFromIssues(action.issues, FIELD_ORDER);
          const mappedFields = Object.entries(mapped.fields) as [LooFormField, string][];
          if (mappedFields.length > 0) {
            setFormErrors(
              Object.fromEntries(
                mappedFields.map(([field, message]) => [
                  field,
                  `${FIELD_LABELS[field]}: ${message}`,
                ]),
              ),
            );
            showSubmitError(
              mapped.other.length > 0
                ? { kind: "message", message: action.message, details: mapped.other }
                : null,
              errorSummaryRef,
            );
          } else {
            showSubmitError(
              { kind: "message", message: action.message, details: action.details },
              alertsRef,
            );
          }
          return;
        }
      }
    } catch {
      showSubmitError(
        { kind: "message", message: "Something went wrong. Please try again." },
        alertsRef,
      );
    }
  };

  /** The review sheet (or, when it is skipped, the save itself) for `next`. */
  const proceed = (next: LooFormState) => {
    if (reviewRequired) setStatus({ kind: "reviewing" });
    else save(next);
  };

  /**
   * Everything after the location is settled: nothing left to save, or the review sheet (the one
   * confirmation for a move: it lists "Location: Moved 23 m north-east").
   */
  const continueSave = (next: LooFormState) => {
    const keys = buildLooPatch({
      initial: base.initial,
      initialForm: base.initialForm,
      form: next,
      mode,
    }).changedKeys;
    // The pin went back where it was and nothing else changed: there is nothing to send.
    if (mode === "edit" && keys.length === 0) return;
    proceed(next);
  };

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (status.kind !== "editing" || !canSave) return;
    // Save waits for the picker: it keeps a safe pending move, or says what has to be answered.
    let picker: PickerResolution = { kind: "ok", location: form.location, source: null };
    const handle = pickerRef.current;
    if (handle) {
      setStatus({ kind: "resolving" });
      try {
        // For Save: a jump to typed coordinates or the device's position is kept, and then
        // listed in the review sheet like a dragged move, rather than refused with an error
        // after the bar said "Save 1 change".
        picker = await handle.resolve({ save: true });
      } finally {
        setStatus(EDITING);
      }
    }
    let next = latestFormRef.current;
    if (picker.kind === "ok" && picker.location) {
      next = { ...next, location: picker.location };
      latestFormRef.current = next;
      setPendingLocation(null);
    }
    if (!validate(next, picker)) return;
    if (picker.kind === "unplaced") {
      setStatus({ kind: "pinCheck", accuracy: picker.accuracy });
      return;
    }
    continueSave(next);
  };

  /** "Yes, it's on the toilet": keep the never-moved pin where the map opened, then carry on. */
  const confirmPinWhereItIs = () => {
    setStatus(EDITING);
    const at: LatLng | null = pickerRef.current?.placeHere() ?? null;
    if (!at) return;
    const next = { ...latestFormRef.current, location: at };
    latestFormRef.current = next;
    setPendingLocation(null);
    if (!validate(next, { kind: "ok", location: at, source: "confirmed" })) return;
    continueSave(next);
  };

  const loadLatestKeepingChanges = () => {
    if (submitError?.kind !== "conflict") return;
    const rebased = rebaseOnCurrent({
      current: submitError.current,
      initialForm: base.initialForm,
      form,
      mode,
    });
    setBase({ initial: rebased.initial, initialForm: rebased.initialForm });
    setForm(rebased.form);
    setLocationIssue(null);
    setBaseVersion((v) => v + 1);
    setSubmitError(null);
    setFormErrors({});
  };

  const discardRestoredDraft = () => {
    clearDraft(storageKey);
    setForm(formStateFromLoo(base.initial, mode));
    setBaseVersion((v) => v + 1);
    setFormErrors({});
    setDraftRestored(false);
    setDraftConflicts(null);
  };

  /** Put the user's own draft values back over the newer ones someone else saved. */
  const restoreMyDraftValues = () => {
    if (!draftConflicts) return;
    setForm((f) => ({ ...f, ...draftConflicts.values }));
    setBaseVersion((v) => v + 1);
    setDraftConflicts(null);
  };

  const cancelHref = mode === "edit" && looId ? `/loos/${encodeURIComponent(looId)}` : "/";
  const fallbackPath =
    mode === "edit" && looId ? `/loos/${encodeURIComponent(looId)}/edit` : "/loos/add";
  // Edit only: a way to report the toilet gone (or ask to restore it, if it already is).
  const reportLink =
    mode !== "edit" || !looId
      ? null
      : base.initial?.active === false
        ? {
            lead: "This toilet is marked as removed.",
            label: "Restore it",
            href: `/loos/${encodeURIComponent(looId)}?restore=1`,
          }
        : {
            lead: "Has it closed, or is it a duplicate?",
            label: "Report a problem",
            href: `/loos/${encodeURIComponent(looId)}/remove`,
          };

  if (outcome) {
    // This visitor already had a change to this toilet waiting (read when the form opened).
    const earlierWaiting = pendingSuggestion ? ` ${EARLIER_CHANGE_WAITING}` : null;
    const toiletHref = mode === "edit" && looId ? `/loos/${encodeURIComponent(looId)}` : null;
    // One outcome pattern (shared with the report flow): a heading, a Notice saying what
    // happens next, then the next step as the primary button.
    return (
      <div class={styles.page}>
        <div ref={outcomeRef} tabIndex={-1} class={styles.outcome}>
          <h1 class={styles.heading}>
            {outcome === "queued"
              ? "Thanks — a moderator will review your suggestion"
              : "No changes needed"}
          </h1>
          {outcome === "queued" && explanation ? (
            <Notice tone="info" announce="off">
              {explanation}
              {earlierWaiting}
            </Notice>
          ) : outcome === "queued" ? (
            <Notice tone="success" announce="off">
              {mode === "edit"
                ? "Your changes are awaiting review by a moderator, and will appear on the map if a moderator approves them."
                : "The new toilet is awaiting review by a moderator, and will appear on the map if a moderator approves it."}
              {earlierWaiting}
            </Notice>
          ) : (
            <Notice tone="info" announce="off">
              No changes were needed — this toilet already has these details.
            </Notice>
          )}
        </div>
        <div class={styles.outcomeActions}>
          {toiletHref && (
            <Button variant="primary" href={toiletHref}>
              View this toilet
            </Button>
          )}
          <Button variant={toiletHref ? "secondary" : "primary"} href="/">
            Back to map
          </Button>
        </div>
        {outcome === "queued" && !isAuthenticated && (
          <p class={styles.signInPrompt}>
            <a href={loginHref(toiletHref ?? "/")}>{SIGN_IN_NEXT_TIME}</a>.
          </p>
        )}
        {outcome === "queued" && isAuthenticated && (
          <p class={styles.signInPrompt}>
            You can follow this in <a href={CONTRIBUTIONS_PATH}>your contributions</a>.
          </p>
        )}
      </div>
    );
  }

  const errorEntries = FIELD_ORDER.filter((field) => formErrors[field]).map(
    (field) => [field, formErrors[field] as string] as const,
  );
  const describedBy = (field: LooFormField, hintId?: string) =>
    [hintId, formErrors[field] ? `error-${field}` : undefined].filter(Boolean).join(" ") ||
    undefined;
  /**
   * Save was blocked by the picker: its own line (or question, or Zoom in button) is the
   * message in place, so the field error isn't shown as well.
   */
  const pickerIssueShown = locationIssue !== null;
  const fieldError = (field: LooFormField) =>
    formErrors[field] ? (
      <span id={`error-${field}`} class={styles.fieldError}>
        {formErrors[field]}
      </span>
    ) : null;

  const tri = (field: TriStateField, label: string, hint?: string) => (
    <div id={fieldId(field)} class={styles.triField}>
      <TriStateToggle
        name={field}
        label={label}
        hint={hint}
        value={form[field]}
        error={formErrors[field]}
        onChange={setTri(field)}
      />
    </div>
  );

  const saveLabel =
    status.kind === "saved"
      ? "Saved"
      : status.kind === "submitting"
        ? "Saving…"
        : mode === "add"
          ? "Add toilet"
          : changeCount === 0
            ? "No changes to save"
            : `Save ${changeCount} change${changeCount === 1 ? "" : "s"}`;

  // A move over 50 m (`BIG_MOVE_METERS`) checked by a moderator even when the rest goes live
  // (see `bigMovesChecked`): the review sheet says so instead of "Your change will go live
  // straight away".
  const bigMoveToReview = moveChecked(form);
  // In queue mode, why a moderator checks a signed-in user's change, known before saving.
  const queueModeNote =
    isAuthenticated && queueMode && !canWriteDirectly
      ? queuedExplanation("queue_mode", mode === "add" ? "add" : "edit")
      : null;
  // Says what a save will do, as plain text by the Save button: as the server answered when the
  // page loaded, signed-in users' changes go live straight away (the server may still queue one,
  // and the queued screen then says why). After a kept big move it says nothing: the line under
  // the map says a moderator checks it.
  const saveNotice =
    queueModeNote ??
    (mode === "add"
      ? trusted
        ? ADDED_STRAIGHT_AWAY
        : ADD_MODERATOR_WILL_CHECK
      : trusted
        ? bigMoveToReview
          ? null
          : LIVE_STRAIGHT_AWAY
        : MODERATOR_WILL_CHECK);
  // Why Save is disabled, for screen readers (the label already says "No changes to save").
  const saveHint = mode === "edit" && changeCount === 0 && !sending ? NO_CHANGES_HINT : null;
  // The review sheet says the same thing while it is open.
  const showSaveNotice = saveNotice !== null && !reviewOpen;
  const saveDescribedBy =
    [showSaveNotice && SAVE_NOTICE_ID, saveHint && "save-hint"].filter(Boolean).join(" ") ||
    undefined;

  return (
    <form ref={formRef} class={styles.page} onSubmit={handleSubmit} noValidate>
      <h1 class={styles.heading}>{mode === "edit" ? "Edit toilet" : "Add a toilet"}</h1>
      <p class={styles.intro}>
        Answer what you know. Anything you're not sure about can stay as “Don't know”.
      </p>

      {/* What needs acting on first (errors, then a draft conflict), then what is only
          information (a change already waiting, a restored draft). */}
      {errorEntries.length > 0 && (
        <div ref={errorSummaryRef} tabIndex={-1} class={styles.errorSummary}>
          <Notice tone="error" title="There's a problem" headingLevel={2}>
            <ul class={styles.errorList}>
              {errorEntries.map(([field, message]) => (
                <li key={field}>
                  <a
                    href={`#${fieldId(field)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      const picker = pickerRef.current;
                      if (field === "location" && locationIssue && picker) {
                        document
                          .getElementById(fieldId("location"))
                          ?.scrollIntoView?.({ block: "center" });
                        picker.fixIssue(locationIssue);
                        return;
                      }
                      focusField(fieldId(field));
                    }}
                  >
                    {message}
                  </a>
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}

      <div ref={alertsRef} tabIndex={-1} class={styles.alerts}>
        {submitError?.kind === "message" && (
          <Notice tone="error">
            {submitError.message}
            {submitError.details && submitError.details.length > 0 && (
              <ul class={styles.errorList}>
                {submitError.details.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </Notice>
        )}

        {submitError?.kind === "auth" && (
          <Notice tone="error" title={WRITE_MESSAGES.signInExpired} headingLevel={2}>
            <a
              href={loginHref(currentPath(fallbackPath))}
              onClick={() => {
                // The draft is kept in this tab and restored when the user comes back.
                persistDraft();
                allowUnloadRef.current = true;
              }}
            >
              Sign in again
            </a>{" "}
            — your changes are kept.
          </Notice>
        )}

        {submitError?.kind === "paused" && (
          // The form keeps everything entered, so it can be sent once editing is back.
          <Notice tone="warning" title={WRITE_MESSAGES.pausedTitle} headingLevel={2}>
            {WRITE_MESSAGES.paused} Your changes are still here.
          </Notice>
        )}

        {submitError?.kind === "notFound" && (
          <Notice
            tone="error"
            title="This toilet no longer exists"
            headingLevel={2}
            action={{ label: "Back to map", href: "/" }}
          >
            It may have been removed while you were editing.
          </Notice>
        )}

        {submitError?.kind === "conflict" && (
          <Notice
            tone="warning"
            title={CONFLICT_MESSAGE}
            headingLevel={2}
            announce="assertive"
            actions={
              <Button type="button" variant="primary" onClick={loadLatestKeepingChanges}>
                Load latest and keep my changes
              </Button>
            }
          >
            {submitError.fields.length > 0 ? (
              <>
                <p>These fields you changed have also been changed by someone else:</p>
                <ul class={styles.errorList}>
                  {submitError.fields.map((field) => (
                    <li key={field}>{FIELD_LABELS[field]}</li>
                  ))}
                </ul>
                <p>Loading the latest version keeps your values for these fields.</p>
              </>
            ) : (
              <p>None of the fields you changed were affected. Your changes will be kept.</p>
            )}
          </Notice>
        )}
      </div>

      {draftConflicts && (
        <div class={styles.restored}>
          <Notice
            tone="warning"
            title={CONFLICT_MESSAGE}
            headingLevel={2}
            announce="assertive"
            actions={
              <>
                <Button type="button" variant="primary" onClick={() => setDraftConflicts(null)}>
                  Keep their version
                </Button>
                <Button type="button" variant="secondary" onClick={restoreMyDraftValues}>
                  Use my changes instead
                </Button>
              </>
            }
          >
            <p>You'd also changed these, so we're showing their newer version instead of yours:</p>
            <ul class={styles.errorList}>
              {draftConflicts.fields.map((field) => (
                <li key={field}>{FIELD_LABELS[field]}</li>
              ))}
            </ul>
            <p>Check them before you save, or put your own back.</p>
          </Notice>
        </div>
      )}

      {pendingSuggestion && (
        <div class={styles.restored}>
          <Notice tone="info" title={PENDING_SUGGESTION_TITLE} headingLevel={2} announce="off">
            {/* `trusted` also picks LIVE_STRAIGHT_AWAY over MODERATOR_WILL_CHECK by Save. */}
            {trusted
              ? PENDING_SUGGESTION_BODY
              : `${PENDING_SUGGESTION_BODY} ${PENDING_SUGGESTION_REVIEWED}`}
          </Notice>
        </div>
      )}

      {draftRestored && (
        <div class={styles.restored}>
          <Notice
            tone="info"
            announce="off"
            action={{ label: "Discard", onClick: discardRestoredDraft }}
          >
            Restored your unsaved changes.
            {start.pinSkipped && " The map is where you asked, not where your earlier pin was."}
          </Notice>
        </div>
      )}

      <div class={styles.questions}>
        <Question
          number={1}
          id="q-name"
          title="What's it called?"
          titleFor={fieldId("name")}
          hint="Use the name on the sign, or say where it is, like “Market Square toilets”."
        >
          <InputField
            id={fieldId("name")}
            class={styles.input}
            value={form.name}
            autoComplete="off"
            aria-required="true"
            aria-invalid={formErrors.name ? "true" : undefined}
            aria-describedby={describedBy("name", "q-name-hint")}
            onInput={(e) => setField("name", (e.target as HTMLInputElement).value)}
          />
          {fieldError("name")}
        </Question>

        <Question
          number={2}
          id="q-location"
          anchor="location"
          title="Where is it?"
          // No hint: the picker gives the one instruction for its state (the line under its
          // map; editing opens on the map and its Change location button), so a hint here
          // would only repeat it.
        >
          <div
            id={fieldId("location")}
            tabIndex={-1}
            class={styles.locationField}
            aria-describedby={pickerIssueShown ? undefined : describedBy("location")}
          >
            <LocationPicker
              location={form.location}
              originalLocation={mode === "edit" ? base.initialForm.location : null}
              onChange={setLocation}
              onPendingChange={setPendingLocation}
              onIssueChange={(issue) => {
                // Answered (zoomed in, said it's a different toilet…): the error is out of date.
                if (locationIssue && issue !== locationIssue) {
                  setLocationIssue(null);
                  clearError("location");
                }
              }}
              controllerRef={pickerRef}
              moderatorChecksBigMove={bigMovesChecked}
              blockedIssue={locationIssue}
              mode={mode}
              excludeId={mode === "edit" ? looId : undefined}
              initialView={mode === "add" ? initialView : undefined}
              onMovingChange={(moving) => {
                if (moving) return;
                setLocationIssue(null);
                clearError("location");
              }}
              onEditExisting={(id) => leaveTo(`/loos/${encodeURIComponent(id)}/edit`)}
              onRestoreExisting={(id) => leaveTo(`/loos/${encodeURIComponent(id)}?restore=1`)}
            />
          </div>
          {/* A blocked pin's message is in the picker (its line or question): not said twice. */}
          {!pickerIssueShown && fieldError("location")}
        </Question>

        <Question
          number={3}
          id="q-who"
          title="Who can use it?"
          hint="Choose Yes, No or Don't know for each."
        >
          <div class={styles.triGrid}>
            {tri("women", FIELD_LABELS.women)}
            {tri("men", FIELD_LABELS.men)}
          </div>
        </Question>

        <Question number={4} id="q-access" title="Accessibility and facilities">
          <div class={styles.triStack}>
            {tri("accessible", "Is there a wheelchair-accessible toilet?")}
            {tri("radar", "Does it need a RADAR key?", "RADAR keys open locked accessible toilets")}
          </div>
          <div class={`${styles.triGrid} ${styles.triGridAfter}`}>
            {tri("babyChange", FIELD_LABELS.babyChange)}
            {tri("children", FIELD_LABELS.children)}
            {tri("allGender", FIELD_LABELS.allGender, "One toilet anyone can use")}
            {tri("urinalOnly", FIELD_LABELS.urinalOnly, "There are urinals but no cubicles")}
          </div>
          <div class={styles.triStack}>
            {tri("automatic", "Is it an automatic (self-cleaning) toilet?")}
          </div>
        </Question>

        <Question number={5} id="q-cost" title="Payment">
          <div class={styles.triStack}>
            {tri("noPayment", "Is it free to use?")}
            {form.noPayment === "false" && (
              <div class={styles.field}>
                <label class={styles.fieldLabel} for={fieldId("paymentDetails")}>
                  How much does it cost, and how can people pay?
                </label>
                <InputField
                  id={fieldId("paymentDetails")}
                  class={styles.input}
                  placeholder="For example: 50p, contactless only"
                  value={form.paymentDetails}
                  aria-invalid={formErrors.paymentDetails ? "true" : undefined}
                  aria-describedby={describedBy("paymentDetails")}
                  onInput={(e) => setField("paymentDetails", (e.target as HTMLInputElement).value)}
                />
                {fieldError("paymentDetails")}
              </div>
            )}
          </div>
        </Question>

        <Question number={6} id="q-hours" anchor="hours" title="When is it open?">
          <OpeningHoursInput
            key={baseVersion}
            id={fieldId("openingTimes")}
            value={form.openingTimes}
            error={formErrors.openingTimes}
            onChange={(v) => setField("openingTimes", v)}
          />
        </Question>

        <Question
          number={7}
          id="q-notes"
          anchor="notes"
          title="Anything else people should know?"
          titleFor={fieldId("notes")}
          hint="For example: how to find it, if it's part of a community toilet scheme, if there's a Changing Places toilet, or if it's closed for repairs."
        >
          <TextArea
            id={fieldId("notes")}
            class={styles.input}
            value={form.notes}
            rows={4}
            aria-invalid={formErrors.notes ? "true" : undefined}
            aria-describedby={describedBy("notes", "q-notes-hint")}
            onInput={(e) => setField("notes", (e.target as HTMLTextAreaElement).value)}
          />
          {fieldError("notes")}
        </Question>
      </div>

      {/* The legacy edit page's "Remove the toilet" entry point: someone who opened Edit to
          say it has gone doesn't have to back out to find "Report a problem". */}
      {reportLink && (
        <p class={styles.reportProblem}>
          {reportLink.lead}{" "}
          <a href={reportLink.href} onClick={followInFormLink(reportLink.href)}>
            {reportLink.label}
          </a>
        </p>
      )}

      {/* What Save will do, beside the bar that holds it (the Save button's description). */}
      {showSaveNotice && (
        <p id={SAVE_NOTICE_ID} class={styles.saveLine}>
          <span>{saveNotice}</span>
          {!isAuthenticated && (
            <>
              {" "}
              <a
                href={loginHref(currentPath(fallbackPath))}
                onClick={() => {
                  // Changes so far are kept as a draft and restored after signing in.
                  allowUnloadRef.current = true;
                }}
              >
                {mode === "add" ? SIGN_IN_TO_ADD_LIVE : SIGN_IN_TO_GO_LIVE}
              </a>
              .
            </>
          )}
        </p>
      )}

      <div
        class={[styles.actionBar, actionBarHidden && styles.actionBarHidden]
          .filter(Boolean)
          .join(" ")}
        data-action-bar=""
        data-hidden={actionBarHidden ? "true" : undefined}
      >
        <div class={styles.actionBarInner}>
          <a
            class={styles.cancelButton}
            href={cancelHref}
            onClick={(e: MouseEvent) => {
              if (!dirty || opensElsewhere(e)) return;
              e.preventDefault();
              setDiscardTarget(cancelHref);
            }}
          >
            Cancel
          </a>
          <Button
            type="submit"
            variant="primary"
            class={styles.saveButton}
            disabled={sending || !canSave}
            aria-describedby={saveDescribedBy}
          >
            {saveLabel}
          </Button>
          {/* Hidden: only read as the button's description, not again as a line of its own. */}
          {saveHint && (
            <span id="save-hint" hidden>
              {saveHint}
            </span>
          )}
        </div>
      </div>

      <ReviewChanges
        open={reviewOpen}
        mode={mode}
        items={reviewOpen ? describeChanges({ mode, initialForm: base.initialForm, payload }) : []}
        submitting={status.kind === "submitting"}
        saved={status.kind === "saved"}
        canWriteDirectly={trusted}
        moderatorChecksMove={bigMoveToReview}
        moderatorNote={queueModeNote}
        onBack={() => setStatus(EDITING)}
        onConfirm={() => save()}
      />

      <ConfirmDialog
        open={discardTarget !== null}
        tone="destructive"
        title="Discard your changes?"
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={() => {
          const target = discardTarget ?? cancelHref;
          clearDraft(storageKey);
          setDiscardTarget(null);
          navigate(target);
        }}
        onCancel={() => setDiscardTarget(null)}
      >
        <p>
          {mode === "edit"
            ? `You've made ${changeCount} change${changeCount === 1 ? "" : "s"} that haven't been saved.`
            : "The details you've entered for this toilet haven't been saved."}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={status.kind === "pinCheck"}
        title="Is the pin on the toilet?"
        confirmLabel="Yes, it's on the toilet"
        cancelLabel="Move the map"
        // Moving the map is the safer answer: a pin left where the map opened is often wrong.
        initialFocus="cancel"
        onConfirm={confirmPinWhereItIs}
        onCancel={() => {
          setStatus(EDITING);
          pickerRef.current?.focusMap();
        }}
        onDismiss={() => setStatus(EDITING)}
      >
        <p>
          {status.kind === "pinCheck" && status.accuracy !== undefined
            ? "The pin is only at your approximate location."
            : "You haven't moved the map, so the pin is where the map opened."}
        </p>
      </ConfirmDialog>
    </form>
  );
}
