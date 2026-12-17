import type { Config, DateField, Period, WeekStart } from "./types.ts";

export const DATE_FIELD_VALUES = ["committer", "author"] as const;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const PERIODS = ["today", "yesterday", "this-week", "last-week", "this-month", "last-month"] as const;

// The value of Date.getDay() for the first day of the week.
export const WEEK_START_DAYS = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
} as const;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_ONLY = /^(\d{4})-(\d{2})$/;

export function isDateField(value: unknown): value is DateField {
  return DATE_FIELD_VALUES.some((candidate) => candidate === value);
}

// The CLI flag wins over the config key. Without either, Git's own date is used.
export function resolveDateField(cli: string | undefined, config: Config): DateField {
  if (cli === undefined) return config.dateField ?? "committer";

  if (!isDateField(cli)) {
    throw new Error(`Invalid --date-field value: ${cli}. Use ${DATE_FIELD_VALUES.join(", ")}.`);
  }

  return cli;
}

// A date-only value (YYYY-MM-DD) is local midnight, not UTC midnight. With
// endOfDay it is the start of the next local day, so --until includes the
// given day. Any other value goes through the Date parser, which honors an
// explicit offset or Z.
export function parseDate(value: string, label: string, options: { endOfDay?: boolean } = {}): Date {
  const match = DATE_ONLY.exec(value.trim());
  let date: Date;

  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    date = new Date(year, month - 1, day);

    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      throw new Error(`Invalid ${label} date: ${value}`);
    }

    if (options.endOfDay) {
      date = new Date(year, month - 1, day + 1);
    }
  } else {
    date = new Date(value);
  }

  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ${label} date: ${value}`);
  }

  return date;
}

// A month (YYYY-MM) runs from local midnight on its first day to local
// midnight on the first day of the next month.
export function parseMonth(value: string): { since: Date; until: Date } {
  const match = MONTH_ONLY.exec(value.trim());
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  const since = new Date(year, month - 1, 1);

  // The year check rejects 0000 to 0099, which the Date constructor maps to 1900 to 1999.
  if (!match || month < 1 || month > 12 || since.getFullYear() !== year) {
    throw new Error(`Invalid --month value: ${value}. Use YYYY-MM, for example 2026-07.`);
  }

  return { since, until: new Date(year, month, 1) };
}

export function isPeriod(value: string): value is Period {
  return PERIODS.some((period) => period === value);
}

// A named period in local time, relative to the reference date. A period that
// has not ended (today, this-week, this-month) stops at the reference date.
// The others stop at local midnight after their last day. A week starts on
// weekStartsOn, which defaults to Monday. The Date constructor does the day
// arithmetic, so a daylight saving change does not shift the boundaries.
export function resolvePeriod(
  value: string,
  reference: Date,
  weekStartsOn: WeekStart = "monday",
): { since: Date; until: Date } {
  if (!isPeriod(value)) {
    throw new Error(`Invalid --period value: ${value}. Use one of ${PERIODS.join(", ")}.`);
  }

  const year = reference.getFullYear();
  const month = reference.getMonth();
  const day = reference.getDate();
  const daysIntoWeek = (reference.getDay() - WEEK_START_DAYS[weekStartsOn] + 7) % 7;

  switch (value) {
    case "today":
      return { since: new Date(year, month, day), until: reference };
    case "yesterday":
      return { since: new Date(year, month, day - 1), until: new Date(year, month, day) };
    case "this-week":
      return { since: new Date(year, month, day - daysIntoWeek), until: reference };
    case "last-week":
      return { since: new Date(year, month, day - daysIntoWeek - 7), until: new Date(year, month, day - daysIntoWeek) };
    case "this-month":
      return { since: new Date(year, month, 1), until: reference };
    case "last-month":
      return { since: new Date(year, month - 1, 1), until: new Date(year, month, 1) };
  }
}

export function assertRangeOrder(since: Date, until: Date): void {
  if (since.getTime() >= until.getTime()) {
    throw new Error(`--since (${formatLocalDateTime(since)}) must be before --until (${formatLocalDateTime(until)})`);
  }
}

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

export function formatLocalDateTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");

  return `${formatLocalDate(date)} ${hours}:${minutes}:${seconds}`;
}
