import { formatDateTime, relativeTime } from "../utils/time";

/** "2 hours ago", with the full date as its tooltip and machine-readable datetime. */
export const TimeAgo = ({ date, now }: { date: Date; now: Date }) => {
  const full = formatDateTime(date);
  return (
    <time datetime={date.toISOString()} title={full}>
      {relativeTime(date, now)}
    </time>
  );
};
