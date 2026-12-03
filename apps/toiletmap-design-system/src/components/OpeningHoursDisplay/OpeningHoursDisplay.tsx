import {
  DAYS,
  type DayLike,
  formatRange,
  isClosedDay,
  normaliseOpeningTimes,
  type OpeningTimesLike,
  SHORT_DAYS,
  sameDay,
  summariseOpeningTimes,
} from "@toiletmap/opening-hours";
import type { ComponentChildren } from "preact";
import { useId, useState } from "preact/hooks";
import DisclosureButton from "../DisclosureButton/DisclosureButton";

export interface OpeningHoursDisplayProps {
  /** Seven days, Monday first; null or undefined when the hours aren't known. */
  hours: OpeningTimesLike | null | undefined;
  /**
   * Today's index (Monday = 0) in the toilet's own time zone, to show today first and mark it
   * in the table. null when it can't be known (a toilet in another time zone): nothing is
   * marked as today.
   */
  today?: number | null;
  /** Shown when the hours aren't known, e.g. "Hours not known. Add them". */
  empty?: ComponentChildren;
  /** A line under the hours, e.g. "Hours may vary on bank holidays". */
  note?: ComponentChildren;
  class?: string;
}

interface Group {
  start: number;
  end: number;
  day: DayLike;
}

/** Consecutive days with the same hours, Monday first. */
export function groupWeek(hours: OpeningTimesLike): Group[] {
  const week = normaliseOpeningTimes(hours);
  const groups: Group[] = [];
  week.forEach((day, index) => {
    const last = groups[groups.length - 1];
    if (last && sameDay(last.day, day)) last.end = index;
    else groups.push({ start: index, end: index, day });
  });
  return groups;
}

const dayRange = (start: number, end: number) =>
  start === end ? SHORT_DAYS[start] : `${SHORT_DAYS[start]}–${SHORT_DAYS[end]}`;

/** The same hours every day (all seven known): one sentence says it all. */
const isUniform = (hours: OpeningTimesLike) =>
  hours.length === DAYS.length &&
  hours.every((day) => Array.isArray(day) && sameDay(day, hours[0]));

/**
 * A week of opening hours, read-only:
 * - the same hours every day: one sentence ("Open 24 hours, every day");
 * - otherwise today first (highlighted), then the week grouped ("Mon–Fri 9am–5pm"), then the
 *   full seven-day table on request, today's row marked with `aria-current="date"`;
 * - not known: the `empty` content.
 *
 * Closed days are shown in the muted style with the word "Closed", so they look different
 * from open ones without relying on colour.
 */
export default function OpeningHoursDisplay({
  hours,
  today = null,
  empty = "Hours not known",
  note,
  class: className,
}: OpeningHoursDisplayProps) {
  const uid = useId();
  const [showTable, setShowTable] = useState(false);
  const classes = `opening-hours-display${className ? ` ${className}` : ""}`;

  if (!Array.isArray(hours) || hours.length !== DAYS.length) {
    return (
      <div class={classes}>
        <p class="opening-hours-display__empty">{empty}</p>
      </div>
    );
  }

  const noteLine = note ? <p class="opening-hours-display__note">{note}</p> : null;

  if (isUniform(hours)) {
    return (
      <div class={classes}>
        <p class="opening-hours-display__summary">{summariseOpeningTimes(hours)}</p>
        {noteLine}
      </div>
    );
  }

  const week = normaliseOpeningTimes(hours);
  const todayKnown = typeof today === "number" && today >= 0 && today < DAYS.length;
  const tableId = `${uid}-week`;

  return (
    <div class={classes}>
      {todayKnown && (
        <p class="opening-hours-display__today" data-closed={isClosedDay(week[today]) || undefined}>
          <span class="opening-hours-display__today-label">Today</span>{" "}
          {isClosedDay(week[today]) ? "Closed" : formatRange(week[today])}
        </p>
      )}
      <ul class="opening-hours-display__groups">
        {groupWeek(hours).map(({ start, end, day }) => (
          <li
            key={start}
            class="opening-hours-display__group"
            data-closed={isClosedDay(day) || undefined}
          >
            <span class="opening-hours-display__days">{dayRange(start, end)}</span>
            <span class="opening-hours-display__range">{formatRange(day)}</span>
          </li>
        ))}
      </ul>
      <DisclosureButton
        expanded={showTable}
        controls={showTable ? tableId : undefined}
        onToggle={setShowTable}
        class="opening-hours-display__toggle"
      >
        {showTable ? "Hide every day" : "Show every day"}
      </DisclosureButton>
      {showTable && (
        <table id={tableId} class="opening-hours-display__table">
          <tbody>
            {DAYS.map((day, i) => {
              const isToday = todayKnown && i === today;
              return (
                <tr
                  key={day}
                  data-today={isToday || undefined}
                  data-closed={isClosedDay(week[i]) || undefined}
                  aria-current={isToday ? "date" : undefined}
                >
                  <th scope="row">
                    {day}
                    {isToday && <span class="visually-hidden"> (today)</span>}
                  </th>
                  <td>{formatRange(week[i])}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {noteLine}
    </div>
  );
}
