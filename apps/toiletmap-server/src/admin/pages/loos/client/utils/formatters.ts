/**
 * Formatting utilities for Loos List client components
 */

import { is24h, normaliseOpeningTimes } from "@toiletmap/opening-hours";

const numberFormatter = new Intl.NumberFormat("en-GB");

/**
 * Format a date string in British locale format (DD Mon YYYY), in UK time
 */
export const formatDate = (value?: string | null): string => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Europe/London",
  });
};

/**
 * Format a number using British locale
 */
export const formatNumber = (value: number): string => {
  return numberFormatter.format(value);
};

/**
 * A short label for a week's opening times, by the rules of
 * `@toiletmap/opening-hours`: `null` is unknown, a week of `[]` is closed, and
 * a week of 24-hour days (an equal pair, or 00:00-24:00) is open 24 hours.
 */
export const getOpeningLabel = (openingTimes: unknown): string => {
  if (!Array.isArray(openingTimes)) return "Hours unknown";
  const week = normaliseOpeningTimes(openingTimes);
  if (week.every((day) => is24h(day))) return "Open 24h";
  if (week.every((day) => day.length !== 2)) return "Closed";
  return "Custom hours";
};

/**
 * Get status label and tone from active flag
 */
export const getStatusInfo = (active: boolean | null): { label: string; tone: string } => {
  if (active === true) return { label: "Active", tone: "positive" };
  if (active === false) return { label: "Inactive", tone: "negative" };
  return { label: "Status unknown", tone: "muted" };
};

/**
 * Get verification label from verification date
 */
export const getVerificationLabel = (verificationDate: string | null): string => {
  return verificationDate ? `Verified ${formatDate(verificationDate)}` : "Awaiting verification";
};

/**
 * Get access label from accessible flag
 */
export const getAccessLabel = (accessible: boolean | null): string => {
  if (accessible === true) return "Accessible";
  if (accessible === false) return "Limited access";
  return "Unknown";
};

/**
 * Get facilities description from facility flags
 */
export const getFacilitiesLabel = (babyChange: boolean | null, radar: boolean | null): string => {
  const facilities: string[] = [];
  if (babyChange === true) facilities.push("Baby change");
  if (babyChange === false) facilities.push("No baby change");
  if (radar === true) facilities.push("RADAR key");
  if (radar === false) facilities.push("Open access");
  return facilities.length ? facilities.join(" / ") : "Details unavailable";
};

/**
 * Get cost label from payment flag
 */
export const getCostLabel = (noPayment: boolean | null): string => {
  if (noPayment === true) return "Free to use";
  if (noPayment === false) return "Paid access";
  return "Unknown";
};
