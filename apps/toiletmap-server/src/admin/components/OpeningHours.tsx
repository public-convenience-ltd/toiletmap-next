import { DAYS, formatRange, londonClock, summariseOpeningTimes } from "@toiletmap/opening-hours";
import type { OpeningTimes } from "../../services/loo/types";
import { Badge, Stack, VisuallyHidden } from "./ds";

/**
 * Read-only opening hours for the admin detail page: a plain-English summary
 * plus one line per day, with today (in Europe/London) highlighted.
 */
export const OpeningHours = (props: { openingTimes: OpeningTimes; now?: Date }) => {
  if (!props.openingTimes) {
    return <p class="admin-muted">Unknown</p>;
  }

  // Check if all days are closed (empty arrays)
  const isClosed = props.openingTimes.every((day) => day.length === 0);
  if (isClosed) {
    return <Badge tone="error">Closed</Badge>;
  }

  const today = londonClock(props.now ?? new Date()).dayIndex;

  return (
    <Stack space="2xs">
      <p data-testid="opening-hours-summary">
        <strong>{summariseOpeningTimes(props.openingTimes)}</strong>
      </p>
      <ul class="admin-hours">
        {props.openingTimes.map((times, index) => {
          const dayName = DAYS[index];
          const isToday = index === today;

          return (
            <li key={dayName} class={isToday ? "admin-hours__today" : undefined}>
              <span>
                {dayName}
                {isToday && <VisuallyHidden> (today)</VisuallyHidden>}
              </span>
              <span>{formatRange(times)}</span>
            </li>
          );
        })}
      </ul>
    </Stack>
  );
};
