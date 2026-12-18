/**
 * Numbers as people read them in a chart's text: counts, shares of a whole and changes.
 * Every chart shows its figures as text beside the drawing, so these are the words a chart
 * actually says.
 */

const countFormat = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

/** What a share or a change says when there is nothing to compare: an en dash. */
const NOTHING = "–";

/** A share above 0 that would round to 0%. */
const UNDER_ONE = "under 1%";

/** A share below 100 that would round to 100%. */
const OVER_99 = "over 99%";

/** Two fractions of a percentage point closer than this are a tie in {@link splitShares}. */
const FRACTION_TIE = 1e-9;

const isCount = (value: number) => Number.isFinite(value);

/** A count with en-GB grouping: `16176` is "16,176". Fractions are rounded. */
export const formatCount = (value: number): string =>
  isCount(value) ? countFormat.format(value) : NOTHING;

/**
 * `part` as a whole percentage of `whole`: "42%". Never "0%" for a part that exists, nor
 * "100%" for one that is not the whole: below 1% is "under 1%", above 99% (but short of the
 * whole) is "over 99%". A part larger than the whole is "100%", a negative part "0%". With no
 * whole (zero, negative or not a number) there is no share: "–".
 */
export const formatShare = (part: number, whole: number): string => {
  if (!isCount(whole) || whole <= 0 || !isCount(part)) return NOTHING;
  if (part <= 0) return "0%";
  if (part >= whole) return "100%";
  const share = (part / whole) * 100;
  if (share < 1) return UNDER_ONE;
  if (share > 99) return OVER_99;
  return `${Math.round(share)}%`;
};

/**
 * Whole percentages of the parts' sum that add up to exactly 100 (largest remainder): each
 * part gets its share rounded down, and the points left go to the parts with the largest
 * fractions (the larger part first on a tie, then the earlier). For the parts of one whole
 * shown side by side, such as yes, no and not known. A very small part can come out as 0
 * here: for one figure on its own use {@link formatShare}. With nothing to share (every part
 * zero, negative or not a number) every share is 0.
 */
export const splitShares = (parts: readonly number[]): number[] => {
  const clean = parts.map((part) => (isCount(part) && part > 0 ? part : 0));
  const sum = clean.reduce((total, part) => total + part, 0);
  if (sum <= 0) return clean.map(() => 0);

  const exact = clean.map((part) => (part / sum) * 100);
  const shares = exact.map(Math.floor);
  let left = 100 - shares.reduce((total, share) => total + share, 0);
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value), part: clean[index] }))
    .filter(({ part }) => part > 0)
    .sort((a, b) => {
      // Fractions equal but for floating-point noise (1/6 and 4/6 of 100) are a tie.
      const byFraction = b.fraction - a.fraction;
      if (Math.abs(byFraction) > FRACTION_TIE) return byFraction;
      return b.part - a.part || a.index - b.index;
    });
  for (const { index } of order) {
    if (left <= 0) break;
    shares[index] += 1;
    left -= 1;
  }
  return shares;
};

/**
 * The change from `previous` to `current`, signed: "+1,204", "−37" (a minus sign, U+2212) or
 * "0". "–" when either value is missing or not a number, as on a day with no snapshot.
 */
export const formatChange = (
  previous: number | null | undefined,
  current: number | null | undefined,
): string => {
  if (previous == null || current == null || !isCount(previous) || !isCount(current)) {
    return NOTHING;
  }
  const difference = Math.round(current - previous);
  if (difference > 0) return `+${formatCount(difference)}`;
  if (difference < 0) return `\u2212${formatCount(-difference)}`;
  return "0";
};
