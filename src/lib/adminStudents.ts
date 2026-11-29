// Admin student table (P1-F).
//
// Single-purpose module for the Admin dashboard's student table. It owns:
//   1. the request contract for GET /api/v1/admin/students,
//   2. validation of the list response envelope at the integration boundary,
//   3. the pure query-state transitions (search/filters/page/pageSize), so the
//      "one coherent effective query" rules can be executed in tests,
//   4. the request lifecycle: cancellation, stale-response protection, retry,
//      post-mutation refresh and one-step out-of-range page correction.
//
// It is React-free and dependency-free beyond the shared API origin, so the
// behaviour is executable by the Node test suite without a browser or a React
// test renderer. It is not a general fetching framework: it serves this one
// endpoint, and the KPI statistics keep their own module (`adminStats.ts`).
import { API_BASE } from "@/lib/config";

/** Path of the bounded, Admin-only student list endpoint (P1-B/P1-C). */
export const ADMIN_STUDENTS_PATH = "/api/v1/admin/students";

/** Absolute URL used by the dashboard, composed from the configured origin. */
export const ADMIN_STUDENTS_URL = `${API_BASE}${ADMIN_STUDENTS_PATH}`;

/** Page sizes the UI may offer. The backend allowlist is a superset (max 100). */
export const STUDENT_PAGE_SIZES = [5, 10, 20, 30] as const;
export type StudentPageSize = (typeof STUDENT_PAGE_SIZES)[number];
export const DEFAULT_STUDENT_PAGE_SIZE: StudentPageSize = 20;

/** Status options shown in the existing Admin filter. */
export const STUDENT_STATUS_FILTERS = ["all", "active", "checked", "completed"] as const;
export type StudentStatusFilter = (typeof STUDENT_STATUS_FILTERS)[number];

/** Blocked/unblocked is an account state, never a status (P1-C contract). */
export const STUDENT_ACCOUNT_STATES = ["all", "blocked", "unblocked"] as const;
export type StudentAccountState = (typeof STUDENT_ACCOUNT_STATES)[number];

/** Approved (P1-A) debounce window for the search box. */
export const SEARCH_DEBOUNCE_MS = 400;

/**
 * How many automatic page corrections one request may perform (P1-G).
 *
 * The first correction asks for the server's own `totalPages`; if the
 * population shrinks again before that response, the second correction asks for
 * page 1, which is always valid because `totalPages >= 1`. The loop is therefore
 * bounded at two corrections (three requests) and can always terminate.
 */
export const MAX_PAGE_CORRECTIONS = 2;

/** Shown when the requested page disappeared and page 1 had to be used. */
export const PAGE_OUT_OF_RANGE_NOTICE =
  "The requested page is no longer available. Showing the first page.";

/** The backend rejects longer terms rather than truncating them. */
export const MAX_SEARCH_LENGTH = 100;

export const STUDENT_LIST_ERROR_MESSAGE = "Could not load students.";
export const SEARCH_TOO_LONG_MESSAGE = `Search is limited to ${MAX_SEARCH_LENGTH} characters.`;
export const SEARCH_CONTROL_MESSAGE = "Search must not contain control characters.";

// Same character class the backend rejects (C0 controls, DEL and C1 controls).
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;

/* =========================
   Row and query types
   ========================= */

/**
 * A student row as the endpoint actually returns it (explicit projection).
 * Fields are optional because the projection is explicit and the records are
 * historical: `status` can be missing or a legacy value, `contactNo` can be a
 * number or a string, and `isDeleted` can be any BSON representation of
 * truthiness. `paymentStatus` and mock history are NOT part of this projection.
 */
export type StudentRow = {
  _id: string;
  name?: string | null;
  email?: string | null;
  contactNo?: number | string | null;
  transactionId?: string | null;
  passportNumber?: string | null;
  status?: string | null;
  isDeleted?: boolean | number | string | null;
  createdAt?: string | Date | null;
  mock?: number | string | null;
  totalMock?: number | string | null;
  mockType?: string | null;
  testType?: string | null;
  testSystem?: string | null;
  role?: string | null;
  /** Not in the students projection; kept optional for historical consumers. */
  paymentStatus?: string | null;
};

/** The single authoritative server-side query state owned by the dashboard. */
export type StudentListQuery = {
  search: string;
  status: StudentStatusFilter;
  accountState: StudentAccountState;
  page: number;
  pageSize: StudentPageSize;
};

export const DEFAULT_STUDENT_QUERY: StudentListQuery = {
  search: "",
  status: "all",
  accountState: "all",
  page: 1,
  pageSize: DEFAULT_STUDENT_PAGE_SIZE,
};

export type StudentListFilters = {
  search: string;
  status: string | null;
  accountState: StudentAccountState;
};

export type StudentListResult = {
  users: StudentRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
  totalPopulation: number;
  filters: StudentListFilters;
  generatedAt: string;
};

export type StudentListState = {
  result: StudentListResult | null;
  loading: boolean;
  error: string | null;
  /**
   * A visible, non-error explanation of a bounded page correction (P1-G).
   * `null` for an ordinary successful page, so an impossible page is never
   * presented as if it were the page the admin asked for.
   */
  notice: string | null;
};

export const initialStudentListState = (loading = false): StudentListState => ({
  result: null,
  loading,
  error: null,
  notice: null,
});

/* =========================
   Search validation and query transitions
   ========================= */

export const normaliseSearchInput = (raw: string): string => (typeof raw === "string" ? raw.trim() : "");

export type SearchValidation =
  | { ok: true; search: string }
  | { ok: false; message: string };

/**
 * Validate a raw search box value exactly as the backend will.
 * Never truncates: a term the server would reject is reported, not shortened
 * into a different query.
 */
export const validateSearchInput = (raw: string): SearchValidation => {
  const search = normaliseSearchInput(raw);
  if (CONTROL_CHARACTERS.test(search)) return { ok: false, message: SEARCH_CONTROL_MESSAGE };
  if (search.length > MAX_SEARCH_LENGTH) return { ok: false, message: SEARCH_TOO_LONG_MESSAGE };
  return { ok: true, search };
};

export type SearchTransition = { ok: true; query: StudentListQuery } | { ok: false; message: string };

/**
 * Apply a debounced search box value as ONE query transition: the effective
 * search and the page reset are computed together, so no request is ever issued
 * with the new search and the old page.
 */
export const resolveSearchTransition = (
  rawInput: string,
  query: StudentListQuery
): SearchTransition => {
  const validated = validateSearchInput(rawInput);
  if (!validated.ok) return { ok: false, message: validated.message };
  return { ok: true, query: { ...query, search: validated.search, page: 1 } };
};

/** Status change: resets to page 1 and preserves every other filter. */
export const withStatus = (
  query: StudentListQuery,
  status: StudentStatusFilter
): StudentListQuery => ({ ...query, status, page: 1 });

/** Account-state change: resets to page 1 and preserves every other filter. */
export const withAccountState = (
  query: StudentListQuery,
  accountState: StudentAccountState
): StudentListQuery => ({ ...query, accountState, page: 1 });

/** Page-size change: resets to page 1. */
export const withPageSize = (
  query: StudentListQuery,
  pageSize: StudentPageSize
): StudentListQuery => ({ ...query, pageSize, page: 1 });

/** Page change: never below 1; keeps search and filters. */
export const withPage = (query: StudentListQuery, page: number): StudentListQuery => {
  const safe = Number.isFinite(page) ? Math.trunc(page) : 1;
  return { ...query, page: Math.max(1, safe) };
};

/* =========================
   Request contract
   ========================= */

export class StudentQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudentQueryError";
  }
}

/**
 * Query parameters for one list request.
 *
 * Only page, pageSize, search, status and accountState are ever sent. `all`
 * filters and an empty search are OMITTED rather than sent as inert values.
 * Invalid values throw instead of being silently rewritten into a different
 * query.
 */
export const buildStudentListParams = (query: StudentListQuery): Record<string, string> => {
  if (!Number.isInteger(query.page) || query.page < 1) {
    throw new StudentQueryError("page must be a positive integer.");
  }
  if (!STUDENT_PAGE_SIZES.includes(query.pageSize)) {
    throw new StudentQueryError("Unsupported page size.");
  }
  if (!STUDENT_STATUS_FILTERS.includes(query.status)) {
    throw new StudentQueryError("Unsupported status filter.");
  }
  if (!STUDENT_ACCOUNT_STATES.includes(query.accountState)) {
    throw new StudentQueryError("Unsupported account-state filter.");
  }
  const validated = validateSearchInput(query.search);
  if (!validated.ok) throw new StudentQueryError(validated.message);

  const params: Record<string, string> = {
    page: String(query.page),
    pageSize: String(query.pageSize),
  };
  if (validated.search) params.search = validated.search;
  if (query.status !== "all") params.status = query.status;
  if (query.accountState !== "all") params.accountState = query.accountState;
  return params;
};

/* =========================
   Response validation
   ========================= */

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const isPositiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/**
 * Validate the list envelope. Returns null for anything that is not exactly the
 * agreed shape, so a malformed response becomes a visible error instead of a
 * fabricated empty page.
 */
export const parseStudentListResponse = (
  payload: unknown,
  expected: StudentListQuery
): StudentListResult | null => {
  if (!isPlainObject(payload)) return null;

  const { users, page, pageSize, total, totalPages, hasMore, totalPopulation, filters, generatedAt } =
    payload;

  if (!Array.isArray(users)) return null;
  if (!isPositiveInt(page) || !isPositiveInt(pageSize)) return null;
  if (!isCount(total) || !isPositiveInt(totalPages)) return null;
  if (typeof hasMore !== "boolean") return null;
  if (!isCount(totalPopulation)) return null;
  if (!isPlainObject(filters)) return null;
  if (typeof generatedAt !== "string" || Number.isNaN(Date.parse(generatedAt))) return null;

  // The returned page must be the page that was asked for, at the asked-for size.
  if (page !== expected.page) return null;
  if (pageSize !== expected.pageSize) return null;
  // A page can never contain more rows than it asked for.
  if (users.length > pageSize) return null;

  // The effective filters must describe the request that was made.
  const expectedStatus = expected.status === "all" ? null : expected.status;
  const expectedSearch = normaliseSearchInput(expected.search);
  if (filters.search !== expectedSearch) return null;
  if (filters.status !== expectedStatus) return null;
  if (filters.accountState !== expected.accountState) return null;

  const rows: StudentRow[] = [];
  for (const row of users) {
    if (!isPlainObject(row)) return null;
    if (typeof row._id !== "string" || row._id === "") return null;
    rows.push(row as StudentRow);
  }

  return {
    users: rows,
    page,
    pageSize,
    total,
    totalPages,
    hasMore,
    totalPopulation,
    filters: {
      search: filters.search as string,
      status: (filters.status as string | null) ?? null,
      accountState: filters.accountState as StudentAccountState,
    },
    generatedAt,
  };
};

/* =========================
   Request lifecycle
   ========================= */

/** Minimal shape of the shared Axios client, so tests can inject a fake. */
export type StudentListClient = {
  get: (
    url: string,
    config: { params: Record<string, string>; signal: AbortSignal }
  ) => Promise<{ data: unknown }>;
};

export type StudentListControllerOptions = {
  client: StudentListClient;
  onChange: (state: StudentListState) => void;
  url?: string;
};

export type StudentListController = {
  /** Issue the query, correcting an out-of-range page once. */
  request: (query: StudentListQuery) => Promise<StudentListResult | null>;
  /** Re-issue the last requested query (post-mutation refresh). */
  refresh: () => Promise<StudentListResult | null>;
  /** Re-issue the last requested query (user-initiated retry). */
  retry: () => Promise<StudentListResult | null>;
  /** Abort the in-flight request and ignore any later result (unmount). */
  cancel: () => void;
  /** True when the published result already answers this exact query. */
  matchesServed: (query: StudentListQuery) => boolean;
};

const sameQuery = (a: StudentListQuery | null, b: StudentListQuery): boolean =>
  a !== null &&
  a.search === b.search &&
  a.status === b.status &&
  a.accountState === b.accountState &&
  a.page === b.page &&
  a.pageSize === b.pageSize;

/**
 * Create the list request controller.
 *
 * Guarantees:
 *  - at most one request is in flight; starting a new one aborts the previous;
 *  - only the newest request may change state (generation ticket), so a slow
 *    earlier page/search can never overwrite a newer one, and an older request's
 *    completion cannot clear a newer request's loading flag;
 *  - an aborted or superseded request emits nothing at all;
 *  - an out-of-range page is corrected at most twice: first via the backend's
 *    `totalPages`, then via page 1, which is always valid. An impossible page is
 *    never published as an ordinary successful result, and no loop is possible;
 *  - a malformed response is an error, never an empty page.
 */
export const createStudentListController = ({
  client,
  onChange,
  url = ADMIN_STUDENTS_URL,
}: StudentListControllerOptions): StudentListController => {
  let state: StudentListState = initialStudentListState();
  let generation = 0;
  let inFlight: AbortController | null = null;
  let lastQuery: StudentListQuery = DEFAULT_STUDENT_QUERY;
  let served: StudentListQuery | null = null;

  const emit = (patch: Partial<StudentListState>): void => {
    state = { ...state, ...patch };
    onChange(state);
  };

  const run = async (
    query: StudentListQuery,
    correctionsLeft: number,
    notice: string | null = null
  ): Promise<StudentListResult | null> => {
    lastQuery = query;

    generation += 1;
    const ticket = generation;
    if (inFlight) inFlight.abort();
    const controller = new AbortController();
    inFlight = controller;

    const isLatest = () => ticket === generation;

    let params: Record<string, string>;
    try {
      params = buildStudentListParams(query);
    } catch (error) {
      if (!isLatest()) return null;
      inFlight = null;
      served = null;
      emit({
        loading: false,
        error: error instanceof StudentQueryError ? error.message : STUDENT_LIST_ERROR_MESSAGE,
        notice: null,
      });
      return null;
    }

    emit({ loading: true, error: null, notice: null });

    try {
      const response = await client.get(url, { params, signal: controller.signal });
      if (!isLatest()) return null;

      const parsed = parseStudentListResponse(response?.data, query);
      if (!parsed) {
        served = null;
        emit({ loading: false, error: STUDENT_LIST_ERROR_MESSAGE, notice: null });
        return null;
      }

      // The browser asked for a page the query no longer reaches (a mutation or
      // a concurrent registration moved the last page). Correct at most twice:
      // once to the backend's own totalPages, then to page 1, which is always a
      // valid request. Nothing impossible is ever published.
      if (correctionsLeft > 0 && parsed.page > parsed.totalPages) {
        const target = correctionsLeft === MAX_PAGE_CORRECTIONS ? parsed.totalPages : 1;
        const nextNotice =
          correctionsLeft === MAX_PAGE_CORRECTIONS ? null : PAGE_OUT_OF_RANGE_NOTICE;
        return run({ ...query, page: target }, correctionsLeft - 1, nextNotice);
      }

      served = { ...query, page: parsed.page };
      emit({ result: parsed, loading: false, error: null, notice });
      return parsed;
    } catch {
      if (!isLatest()) return null;
      served = null;
      emit({ loading: false, error: STUDENT_LIST_ERROR_MESSAGE, notice: null });
      return null;
    } finally {
      // Never clear the flag of a newer request.
      if (isLatest()) inFlight = null;
    }
  };

  return {
    request: (query) => run(query, MAX_PAGE_CORRECTIONS),
    refresh: () => run(lastQuery, MAX_PAGE_CORRECTIONS),
    retry: () => run(lastQuery, MAX_PAGE_CORRECTIONS),
    cancel: () => {
      generation += 1;
      if (inFlight) inFlight.abort();
      inFlight = null;
    },
    matchesServed: (query) => sameQuery(served, query),
  };
};
