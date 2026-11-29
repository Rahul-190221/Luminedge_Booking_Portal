// Admin dashboard statistics (P1-E).
//
// Single-purpose module for the Admin KPI cards. It owns:
//   1. the request contract for GET /api/v1/admin/students/stats,
//   2. strict validation of the response at the integration boundary,
//   3. calendar-key conversion for the date and month pickers (the picker holds
//      a browser-local Date; the API speaks deterministic YYYY-MM-DD / YYYY-MM),
//   4. the request lifecycle: loading, error, cancellation and stale-response
//      protection.
//
// It is deliberately React-free and has no dependencies beyond the shared API
// origin, so the behaviour is executable by the Node test suite without a
// browser, a bundler or a React test renderer. It is not a general fetching
// framework: it serves this one endpoint only.
import { API_BASE } from "@/lib/config";

/** Path of the population-wide statistics endpoint (P1-D). */
export const ADMIN_STATS_PATH = "/api/v1/admin/students/stats";

/** Absolute URL used by the dashboard. Composed from the configured origin. */
export const ADMIN_STATS_URL = `${API_BASE}${ADMIN_STATS_PATH}`;

/** The statistics contract is defined in Asia/Dhaka (DEC-027). */
export const ADMIN_STATS_TIME_ZONE = "Asia/Dhaka";

/** User-facing failure text. Deliberately generic: no transport detail leaks. */
export const ADMIN_STATS_ERROR_MESSAGE = "Could not load statistics.";

/**
 * A validated statistics response, flattened for display.
 * `dayKey`/`monthKey` record the calendar selection the counts belong to, so the
 * dashboard can prove a rendered number matches the current selection instead
 * of showing a previous selection's count.
 */
export type AdminStats = {
  totalStudents: number;
  dayKey: string;
  dayCount: number;
  monthKey: string;
  monthCount: number;
  timeZone: string;
  generatedAt: string;
};

export type AdminStatsState = {
  stats: AdminStats | null;
  loading: boolean;
  error: string | null;
};

export const initialAdminStatsState = (): AdminStatsState => ({
  stats: null,
  loading: false,
  error: null,
});

/* =========================
   Calendar keys
   ========================= */

const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_KEY_PATTERN = /^(\d{4})-(\d{2})$/;

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const pad2 = (value: number): string => String(value).padStart(2, "0");

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number): number =>
  [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];

/** True only for a real calendar day written as YYYY-MM-DD. */
export const isCalendarDayKey = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const match = DAY_KEY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
};

/** True only for a calendar month written as YYYY-MM. */
export const isCalendarMonthKey = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const match = MONTH_KEY_PATTERN.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
};

/**
 * Calendar day of a picker value, read from the Date's LOCAL calendar fields.
 *
 * The picker hands back a Date representing the calendar day the user clicked,
 * so the local fields are the correct answer for every browser timezone.
 * Converting through `toISOString()` would shift the day whenever the browser
 * offset is not UTC. Returns "" for an unusable Date.
 */
export const calendarDayKeyFromLocalDate = (date: Date): string => {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
};

/** Calendar month of a picker value, read from the Date's LOCAL fields. */
export const calendarMonthKeyFromLocalDate = (date: Date): string => {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad2(date.getMonth() + 1)}`;
};

/**
 * Picker value for a calendar day key: local noon on that day.
 * Noon (not midnight) keeps the rendered day stable across zones and DST.
 */
export const localDateFromCalendarDayKey = (key: string): Date | null => {
  if (!isCalendarDayKey(key)) return null;
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
};

/** Picker value for a calendar month key: local noon on the first of the month. */
export const localDateFromCalendarMonthKey = (key: string): Date | null => {
  if (!isCalendarMonthKey(key)) return null;
  const [year, month] = key.split("-").map(Number);
  return new Date(year, month - 1, 1, 12, 0, 0, 0);
};

/** "November 2026" for "2026-11"; "" when the key is not a month. */
export const monthLabelFromKey = (key: string): string => {
  if (!isCalendarMonthKey(key)) return "";
  const [year, month] = key.split("-").map(Number);
  return `${MONTH_NAMES[month - 1]} ${year}`;
};

/* =========================
   Request contract
   ========================= */

/**
 * Query parameters for one statistics request.
 *
 * Only `date` and `month` are ever sent. Empty or absent selections are
 * OMITTED (never `date=`), which lets the server apply its Asia/Dhaka default.
 * A non-empty but malformed key is a programming error and throws, so it can
 * never be silently replaced by a server default that would mislabel a card.
 */
export const buildStatsQuery = (
  dateKey: string | null,
  monthKey: string | null
): Record<string, string> => {
  const params: Record<string, string> = {};
  if (dateKey !== null && dateKey !== "") {
    if (!isCalendarDayKey(dateKey)) throw new Error(`Invalid statistics date key: ${dateKey}`);
    params.date = dateKey;
  }
  if (monthKey !== null && monthKey !== "") {
    if (!isCalendarMonthKey(monthKey)) throw new Error(`Invalid statistics month key: ${monthKey}`);
    params.month = monthKey;
  }
  return params;
};

/* =========================
   Response validation
   ========================= */

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A count must be a finite, non-negative integer. 0 is legitimate. */
export const isValidStatsCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const readTimeZone = (value: unknown): string | null =>
  typeof value === "string" && value === ADMIN_STATS_TIME_ZONE ? value : null;

export type AdminStatsExpectation = {
  dateKey?: string | null;
  monthKey?: string | null;
};

/**
 * Validate a statistics payload. Returns null for anything that is not exactly
 * the agreed shape, so a malformed response becomes a visible retrieval error
 * instead of a fabricated zero.
 */
export const parseAdminStats = (
  payload: unknown,
  expected: AdminStatsExpectation = {}
): AdminStats | null => {
  if (!isPlainObject(payload)) return null;

  const { totalStudents, day, month, generatedAt } = payload;
  if (!isValidStatsCount(totalStudents)) return null;

  if (!isPlainObject(day) || !isPlainObject(month)) return null;

  const dayKey = day.date;
  const dayCount = day.count;
  const dayTimeZone = readTimeZone(day.timeZone);
  if (!isCalendarDayKey(dayKey) || !isValidStatsCount(dayCount) || !dayTimeZone) return null;

  const monthKey = month.month;
  const monthCount = month.count;
  const monthTimeZone = readTimeZone(month.timeZone);
  if (!isCalendarMonthKey(monthKey) || !isValidStatsCount(monthCount) || !monthTimeZone) return null;

  if (typeof generatedAt !== "string" || Number.isNaN(Date.parse(generatedAt))) return null;

  // The returned keys must describe the selection that was asked for.
  if (expected.dateKey && dayKey !== expected.dateKey) return null;
  if (expected.monthKey && monthKey !== expected.monthKey) return null;

  return {
    totalStudents,
    dayKey,
    dayCount,
    monthKey,
    monthCount,
    timeZone: dayTimeZone,
    generatedAt,
  };
};

/* =========================
   Request lifecycle
   ========================= */

/** Minimal shape of the shared Axios client, so tests can inject a fake. */
export type AdminStatsClient = {
  get: (
    url: string,
    config: { params: Record<string, string>; signal: AbortSignal }
  ) => Promise<{ data: unknown }>;
};

export type AdminStatsControllerOptions = {
  client: AdminStatsClient;
  onChange: (state: AdminStatsState) => void;
  url?: string;
};

export type AdminStatsRequest = {
  /** Issue a statistics request for the given selection (null = omit). */
  request: (dateKey: string | null, monthKey: string | null) => Promise<AdminStats | null>;
  /** Re-issue the last request (used by the Retry action). */
  retry: () => Promise<AdminStats | null>;
  /** Abort the in-flight request and ignore any later result (unmount). */
  cancel: () => void;
};

/**
 * Create the statistics request controller.
 *
 * Guarantees:
 *  - at most one request is in flight; starting a new one aborts the previous;
 *  - only the newest request may change state (generation check), so a slow
 *    earlier response can never overwrite a newer selection, clear a newer
 *    request's loading flag, or overwrite an error;
 *  - an aborted or superseded request emits nothing at all;
 *  - a malformed response is reported as a retrieval error, never as zeros.
 */
export const createAdminStatsController = ({
  client,
  onChange,
  url = ADMIN_STATS_URL,
}: AdminStatsControllerOptions): AdminStatsRequest => {
  let state: AdminStatsState = initialAdminStatsState();
  let generation = 0;
  let inFlight: AbortController | null = null;
  let lastSelection: { dateKey: string | null; monthKey: string | null } = {
    dateKey: null,
    monthKey: null,
  };

  const emit = (patch: Partial<AdminStatsState>): void => {
    state = { ...state, ...patch };
    onChange(state);
  };

  const run = async (
    dateKey: string | null,
    monthKey: string | null
  ): Promise<AdminStats | null> => {
    lastSelection = { dateKey, monthKey };

    // A superseded request must not keep running.
    generation += 1;
    const ticket = generation;
    if (inFlight) inFlight.abort();
    const controller = new AbortController();
    inFlight = controller;

    const isLatest = () => ticket === generation;

    let params: Record<string, string>;
    try {
      params = buildStatsQuery(dateKey, monthKey);
    } catch {
      if (!isLatest()) return null;
      inFlight = null;
      emit({ loading: false, error: ADMIN_STATS_ERROR_MESSAGE });
      return null;
    }

    emit({ loading: true, error: null });

    try {
      const response = await client.get(url, { params, signal: controller.signal });
      if (!isLatest()) return null;
      const parsed = parseAdminStats(response?.data, { dateKey, monthKey });
      if (!parsed) {
        emit({ loading: false, error: ADMIN_STATS_ERROR_MESSAGE });
        return null;
      }
      emit({ stats: parsed, loading: false, error: null });
      return parsed;
    } catch {
      if (!isLatest()) return null;
      emit({ loading: false, error: ADMIN_STATS_ERROR_MESSAGE });
      return null;
    } finally {
      // Never clear the flag of a newer request.
      if (isLatest()) inFlight = null;
    }
  };

  return {
    request: (dateKey, monthKey) => run(dateKey, monthKey),
    retry: () => run(lastSelection.dateKey, lastSelection.monthKey),
    cancel: () => {
      // Bump the generation so the pending promise cannot emit anything.
      generation += 1;
      if (inFlight) inFlight.abort();
      inFlight = null;
    },
  };
};
