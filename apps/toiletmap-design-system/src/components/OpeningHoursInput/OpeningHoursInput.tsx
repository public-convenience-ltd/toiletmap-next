import { useEffect, useId, useRef, useState } from "preact/hooks";
import "./OpeningHoursInput.css";
import {
  allDay24,
  copyDayTo,
  createDefaultOpeningTimes,
  DAYS,
  type DayHours,
  DEFAULT_DAY_HOURS,
  is24h,
  isOpen24Every,
  isOvernight,
  isValidTime,
  normaliseOpeningTimes,
  type OpeningTimes,
  sameDay,
  sameEveryDay,
  summariseOpeningTimes,
  TWENTY_FOUR_HOURS,
  validateDay,
  validateOpeningTimes,
} from "@toiletmap/opening-hours";

export type { DayHours, OpeningTimes };

export interface OpeningHoursInputProps {
  /** `null` means the opening hours are not known. */
  value: OpeningTimes | null;
  onChange: (value: OpeningTimes | null) => void;
  /** Accessible name for the first question (visually hidden). */
  label?: string;
  /**
   * Shown under the editor. When the hours themselves are invalid, the
   * message is rewritten to name the row the user can see (e.g. "every
   * day" rather than "Monday"); any other message is shown as given.
   */
  error?: string;
  /**
   * Put on the first question's group (focusable with `tabIndex=-1`), so an
   * error summary can link to `#id` and move focus to the opening hours.
   * While there is an error, the first invalid time input also carries
   * `data-first-invalid-for="<id>"`, so the form can focus it directly:
   * `document.querySelector('[data-first-invalid-for="hours"]')`.
   */
  id?: string;
}

type Mode = "unknown" | "24h" | "set";
export type OpeningHoursLayout = "same" | "custom";

interface Row {
  key: string;
  /** Full name, used for the legend and control labels ("Monday"). */
  name: string;
  indexes: readonly number[];
}

const ROWS: Record<OpeningHoursLayout, Row[]> = {
  same: [{ key: "all", name: "Every day", indexes: [0, 1, 2, 3, 4, 5, 6] }],
  custom: DAYS.map((day, index) => ({ key: day, name: day, indexes: [index] })),
};

const LAYOUT_OPTIONS: { value: OpeningHoursLayout; label: string }[] = [
  { value: "same", label: "Same every day" },
  { value: "custom", label: "Different on some days" },
];

const allSame = (hours: OpeningTimes) => hours.every((day) => sameDay(day, hours[0]));

/** The simplest layout that shows `hours` without hiding a difference. */
const simplestLayout = (hours: OpeningTimes): OpeningHoursLayout =>
  allSame(hours) ? "same" : "custom";

/**
 * How a message names each day in `layout`: as its row does, so "every day"
 * rather than "Monday" when one row stands for the week.
 */
const dayLabelsFor = (layout: OpeningHoursLayout): string[] =>
  DAYS.map((day) => (layout === "same" ? "every day" : day));

const copyWeek = (hours: OpeningTimes): OpeningTimes => hours.map((day) => [...day] as DayHours);

const sameWeek = (a: OpeningTimes, b: OpeningTimes) => JSON.stringify(a) === JSON.stringify(b);

/** The first open day, else closed. */
const firstOpenDay = (hours: OpeningTimes): DayHours => hours.find((day) => day.length === 2) ?? [];

/** "24:00" is valid data but a time input can't show it; it is the same midnight as "00:00". */
const displayTime = (time: string) => (time === "24:00" ? "00:00" : time);

type DayStatus = "closed" | "open" | "24h";

/** A copy made by "Copy to all open days", undoable while nothing has been edited since. */
interface CopyMade {
  /** The key of the row that was copied from. */
  source: string;
  before: OpeningTimes;
  after: OpeningTimes;
  count: number;
}

/**
 * `keepOpen` is set while the user is typing in a row whose times happen to
 * match (e.g. 09:00 to 17:00 passing through 17:00 to 17:00): such a pair
 * means 24 hours, but the row stays "Open" with its inputs until focus leaves it.
 */
const statusOf = (day: DayHours, keepOpen = false): DayStatus =>
  day.length !== 2 ? "closed" : is24h(day) && !keepOpen ? "24h" : "open";

const STATUS_OPTIONS: { value: DayStatus; label: string }[] = [
  { value: "closed", label: "Closed" },
  { value: "open", label: "Open" },
  { value: "24h", label: "24 hours" },
];

/**
 * Opening hours editor in three steps: whether the hours are known, how they
 * vary through the week, then one row for every day or one per day.
 *
 * `value` is fully controlled. Local state is presentational (which layout of
 * rows to show, falling back to one per day whenever the days differ) plus memory that makes switches undoable: the last
 * custom hours come back after "Don't know" or "Open 24/7", hours collapsed
 * by "Same every day" come back when switching back before editing, and a
 * row set to Closed or 24 hours gets its last times back when set to Open.
 *
 * Switching from "Same every day" to "Different on some days" keeps the hours
 * on all seven rows, so the usual hours are typed once and the exceptions
 * changed after; a hint under the single row says so.
 *
 * In "Different on some days", the row last edited offers "Copy to all open
 * days": a one-shot copy of its hours to every other Open day (Closed and 24
 * hour days are left alone), undoable until the next edit.
 */
export default function OpeningHoursInput({
  value,
  onChange,
  label = "Opening hours",
  error,
  id,
}: OpeningHoursInputProps) {
  const baseId = useId();
  const hours = value === null ? null : normaliseOpeningTimes(value);

  // Existing hours open on the simplest layout that shows every difference.
  const [layout, setLayout] = useState<OpeningHoursLayout>(() =>
    value === null || isOpen24Every(value) ? "same" : simplestLayout(normaliseOpeningTimes(value)),
  );
  // Remembers that "Set the hours" was chosen (or a row edited, or the days merged),
  // so making every day 24 hours doesn't snap the rows away into "Open 24/7".
  const [preferSet, setPreferSet] = useState(false);
  // Rows kept "Open" while their times match mid-edit (see `statusOf`).
  const [keepOpen, setKeepOpen] = useState<ReadonlySet<string>>(() => new Set());

  // The last hours that were neither unknown nor 24/7, restored by "Set the hours".
  const lastCustom = useRef<OpeningTimes | null>(null);
  if (hours && !isOpen24Every(hours)) lastCustom.current = hours;
  // The hours before "Same every day" merged them, while nothing has been edited since.
  const collapsed = useRef<{ before: OpeningTimes; after: OpeningTimes } | null>(null);
  // Each row's last open range, restored when it goes from Closed or 24 hours back to Open.
  const lastRange = useRef<Record<string, [string, string]>>({});
  // The row whose times were last typed (or that was last set to Open): the only
  // row that offers "Copy to all open days", so the grid stays quiet.
  const [lastEdited, setLastEdited] = useState<string | null>(null);
  const [copyMade, setCopyMade] = useState<CopyMade | null>(null);
  // An element id to focus after the next render (the copy's Undo button).
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  });

  const mode: Mode =
    hours === null ? "unknown" : isOpen24Every(hours) && !preferSet ? "24h" : "set";
  const effectiveLayout: OpeningHoursLayout = hours && !allSame(hours) ? "custom" : layout;

  const errorId = `${baseId}-error`;
  const summaryId = `${baseId}-summary`;

  const setRowKeepOpen = (key: string, on: boolean) =>
    setKeepOpen((current) => {
      if (current.has(key) === on) return current;
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const forgetCopy = () => {
    setLastEdited(null);
    setCopyMade(null);
  };

  const chooseMode = (next: Mode) => {
    if (next === mode) return;
    setKeepOpen(new Set());
    collapsed.current = null;
    forgetCopy();
    if (next === "unknown") {
      setPreferSet(false);
      onChange(null);
    } else if (next === "24h") {
      setPreferSet(false);
      onChange(allDay24());
    } else {
      const restored = lastCustom.current
        ? copyWeek(lastCustom.current)
        : createDefaultOpeningTimes();
      setPreferSet(true);
      setLayout(simplestLayout(restored));
      onChange(restored);
    }
  };

  const chooseLayout = (next: OpeningHoursLayout) => {
    if (!hours) return;
    setLayout(next);
    setKeepOpen(new Set());
    forgetCopy();
    const merge = collapsed.current;
    collapsed.current = null;
    if (next === "custom") {
      // Switching back before any edit undoes the merge.
      if (merge && sameWeek(hours, merge.after)) onChange(copyWeek(merge.before));
      return;
    }
    if (allSame(hours)) return;
    const merged = sameEveryDay(firstOpenDay(hours));
    collapsed.current = { before: hours, after: merged };
    setPreferSet(true);
    onChange(merged);
  };

  const setRow = (row: Row, next: DayHours) => {
    if (!hours) return;
    setPreferSet(true);
    setCopyMade(null);
    onChange(
      hours.map((day, index) => (row.indexes.includes(index) ? ([...next] as DayHours) : day)),
    );
  };

  const setStatus = (row: Row, current: DayHours, status: DayStatus) => {
    const keep = keepOpen.has(row.key);
    if (status === statusOf(current, keep)) return;
    if (keep) setRowKeepOpen(row.key, false);
    if (status === "closed") setRow(row, []);
    else if (status === "24h") setRow(row, TWENTY_FOUR_HOURS);
    else {
      setLastEdited(row.key);
      setRow(row, lastRange.current[row.key] ?? DEFAULT_DAY_HOURS);
    }
  };

  const setTime = (row: Row, current: DayHours, position: 0 | 1, time: string) => {
    if (current.length !== 2) return;
    const next: [string, string] = [current[0], current[1]];
    next[position] = time;
    setRowKeepOpen(row.key, is24h(next));
    setLastEdited(row.key);
    setRow(row, next);
  };

  /** Indexes of the days shown as Open (with times, not 24 hours), other than `except`. */
  const otherOpenDays = (week: OpeningTimes, except: number) =>
    ROWS.custom
      .filter((r) => r.indexes[0] !== except)
      .filter((r) => statusOf(week[r.indexes[0]], keepOpen.has(r.key)) === "open")
      .map((r) => r.indexes[0]);

  const copyToOpenDays = (row: Row) => {
    if (!hours) return;
    const source = row.indexes[0];
    const targets = otherOpenDays(hours, source);
    const after = copyDayTo(hours, source, targets);
    // Stay on one row per day, even if every day now matches.
    setLayout("custom");
    setPreferSet(true);
    setKeepOpen(new Set());
    collapsed.current = null;
    setCopyMade({ source: row.key, before: copyWeek(hours), after, count: targets.length });
    focusNext.current = `${baseId}-row-${row.key}-undo`;
    onChange(after);
  };

  const undoCopy = (made: CopyMade) => {
    setCopyMade(null);
    focusNext.current = `${baseId}-row-${made.source}-open`;
    onChange(copyWeek(made.before));
  };

  // The copy can be undone while the hours are still exactly what it made.
  const undoable = copyMade && hours && sameWeek(hours, copyMade.after) ? copyMade : null;

  // Rows that lost focus with matching times become what the data says: 24 hours.
  const leaveRow = (row: Row, event: FocusEvent) => {
    const to = event.relatedTarget as Node | null;
    if (to && (event.currentTarget as Node).contains(to)) return;
    setRowKeepOpen(row.key, false);
  };

  // When the hours are invalid, name the row the user can see.
  const shownError =
    error && hours
      ? (validateOpeningTimes(hours, { dayLabels: dayLabelsFor(effectiveLayout) }) ?? error)
      : error;
  let firstInvalidMarked = false;

  return (
    <div class="oh-input">
      <p class="oh-summary" id={summaryId} role="status">
        {summariseOpeningTimes(hours)}
      </p>

      <fieldset
        class="oh-fieldset oh-step"
        id={id}
        tabIndex={id ? -1 : undefined}
        aria-describedby={shownError ? errorId : undefined}
      >
        <legend class="oh-sr">{label}</legend>
        <div class="oh-segmented oh-mode">
          {(
            [
              ["unknown", "Don't know"],
              ["24h", "Open 24/7"],
              ["set", "Set the hours"],
            ] as const
          ).map(([option, text]) => (
            <label class="oh-toggle-option" key={option}>
              <input
                type="radio"
                class="oh-radio"
                name={`${baseId}-mode`}
                value={option}
                checked={mode === option}
                onChange={() => chooseMode(option)}
              />
              <span class={`oh-toggle-label${mode === option ? " oh-toggle-label--active" : ""}`}>
                {text}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {mode === "unknown" && (
        <p class="oh-hint">
          We'll show the hours as not known. Choose "Set the hours" if you know them.
        </p>
      )}

      {mode === "set" && hours && (
        <>
          <fieldset class="oh-fieldset oh-step">
            <legend class="oh-question">How do the hours vary?</legend>
            <div class="oh-segmented oh-presets">
              {LAYOUT_OPTIONS.map((option) => (
                <label class="oh-toggle-option" key={option.value}>
                  <input
                    type="radio"
                    class="oh-radio"
                    name={`${baseId}-layout`}
                    value={option.value}
                    checked={effectiveLayout === option.value}
                    onChange={() => chooseLayout(option.value)}
                  />
                  <span
                    class={`oh-toggle-label${
                      effectiveLayout === option.value ? " oh-toggle-label--active" : ""
                    }`}
                  >
                    {option.label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div class="oh-grid">
            {ROWS[effectiveLayout].map((row) => {
              const day = hours[row.indexes[0]];
              const status = statusOf(day, keepOpen.has(row.key));
              const rowId = `${baseId}-row-${row.key}`;
              const invalid = !!error && validateDay(day) !== null;
              const overnight = status === "open" && isOvernight(day);
              const sameTimes = status === "open" && is24h(day);
              const noteId = `${rowId}-note`;
              if (status === "open" && day.length === 2 && !is24h(day)) {
                if (isValidTime(day[0]) && isValidTime(day[1])) {
                  lastRange.current[row.key] = [day[0], day[1]];
                }
              }
              const showUndo = effectiveLayout === "custom" && undoable?.source === row.key;
              const offerCopy =
                effectiveLayout === "custom" &&
                !showUndo &&
                lastEdited === row.key &&
                status === "open" &&
                !is24h(day) &&
                isValidTime(day[0]) &&
                isValidTime(day[1]) &&
                otherOpenDays(hours, row.indexes[0]).some((index) => !sameDay(hours[index], day));
              const copiedId = `${rowId}-copied`;
              const invalidOpen = invalid && !isValidTime(day[0]);
              const invalidClose = invalid && !isValidTime(day[1]);
              const firstInvalid = invalidOpen ? 0 : invalidClose ? 1 : null;
              const markFirst = firstInvalid !== null && !firstInvalidMarked;
              if (markFirst) firstInvalidMarked = true;
              const invalidProps = (position: 0 | 1) => ({
                "aria-invalid": (position === 0 ? invalidOpen : invalidClose)
                  ? ("true" as const)
                  : undefined,
                "data-first-invalid-for":
                  markFirst && firstInvalid === position && id ? id : undefined,
              });
              const describedBy = (position: 0 | 1) =>
                [
                  (position === 0 ? invalidOpen : invalidClose) && shownError ? errorId : "",
                  position === 1 && (overnight || sameTimes) ? noteId : "",
                  position === 0 && sameTimes ? noteId : "",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined;

              return (
                <fieldset
                  class={`oh-fieldset oh-day-group${status === "closed" ? " oh-day-group--closed" : ""}`}
                  key={row.key}
                  data-day={row.name}
                  onFocusOut={(event) => leaveRow(row, event)}
                >
                  <legend class="oh-sr">{row.name}</legend>
                  <div class="oh-row">
                    <span class="oh-day" aria-hidden="true">
                      {row.name}
                    </span>

                    <div class="oh-segmented oh-status">
                      {STATUS_OPTIONS.map((option) => (
                        <label class="oh-toggle-option" key={option.value}>
                          <input
                            type="radio"
                            class="oh-radio"
                            name={`${rowId}-status`}
                            value={option.value}
                            checked={status === option.value}
                            onChange={() => setStatus(row, day, option.value)}
                          />
                          <span
                            class={`oh-toggle-label${
                              status === option.value ? " oh-toggle-label--active" : ""
                            }`}
                          >
                            {option.label}
                          </span>
                        </label>
                      ))}
                    </div>

                    {status === "open" && day.length === 2 && (
                      <div class="oh-times">
                        <label class="oh-sr" for={`${rowId}-open`}>
                          {row.name} opening time
                        </label>
                        <input
                          id={`${rowId}-open`}
                          type="time"
                          class="oh-time-field"
                          value={displayTime(day[0])}
                          {...invalidProps(0)}
                          aria-describedby={describedBy(0)}
                          onInput={(e) =>
                            setTime(row, day, 0, (e.target as HTMLInputElement).value)
                          }
                        />
                        <span class="oh-time-sep" aria-hidden="true">
                          to
                        </span>
                        <label class="oh-sr" for={`${rowId}-close`}>
                          {row.name} closing time
                        </label>
                        <input
                          id={`${rowId}-close`}
                          type="time"
                          class="oh-time-field"
                          value={displayTime(day[1])}
                          {...invalidProps(1)}
                          aria-describedby={describedBy(1)}
                          onInput={(e) =>
                            setTime(row, day, 1, (e.target as HTMLInputElement).value)
                          }
                        />
                      </div>
                    )}

                    {(overnight || sameTimes) && (
                      <p class="oh-row-note" id={noteId}>
                        {sameTimes
                          ? "The opening and closing times are the same, so this counts as open 24 hours."
                          : "Closes the next morning"}
                      </p>
                    )}

                    {offerCopy && (
                      <div class="oh-copy">
                        <button
                          type="button"
                          class="oh-link-button"
                          onClick={() => copyToOpenDays(row)}
                        >
                          Copy to all open days
                        </button>
                      </div>
                    )}

                    {showUndo && undoable && (
                      <div class="oh-copy">
                        {/* Not a live region: focus moves to Undo, which reads this line
                            through aria-describedby. A second live region would talk over
                            the summary status above. */}
                        <span id={copiedId}>
                          Copied to {undoable.count} other {undoable.count === 1 ? "day" : "days"}.
                        </span>{" "}
                        <button
                          type="button"
                          id={`${rowId}-undo`}
                          class="oh-link-button"
                          aria-describedby={copiedId}
                          onClick={() => undoCopy(undoable)}
                        >
                          Undo
                        </button>
                      </div>
                    )}
                  </div>
                </fieldset>
              );
            })}
          </div>

          {effectiveLayout === "same" && (
            <p class="oh-hint">
              Some days different? Set the usual hours here, then choose "Different on some days" to
              change just those days.
            </p>
          )}
        </>
      )}

      {shownError && (
        <p class="oh-error" id={errorId} role="alert">
          {shownError}
        </p>
      )}
    </div>
  );
}
