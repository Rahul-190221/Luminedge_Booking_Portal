// P1-F - Admin student table: server-side pagination, search and filters.
//
// Class C: the real TypeScript module is loaded through the repository's
// TypeScript source loader and executed in Node. There is no browser and no
// React renderer; the API client is a fake that records calls and settles on
// demand, so the request lifecycle is genuinely executed. Assertions about JSX
// wiring are source-level and are labelled as such.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const API_ORIGIN = "http://127.0.0.1:4998";

process.env.NEXT_PUBLIC_API_BASE_URL = API_ORIGIN;

register(new URL("./support/logout-loader.mjs", import.meta.url));
register(new URL("./support/typescript-source-loader.mjs", import.meta.url));

const DASHBOARD = "src/app/(withAdmin)/admin/dashboard/page.tsx";
const TABLE = "src/components/tableAdmin.tsx";
const HELPER = "src/lib/adminStudents.ts";
const STATS_HELPER = "src/lib/adminStats.ts";

const source = (relativePath) =>
  fs.readFileSync(path.join(root, relativePath), "utf8").replace(/\r\n/g, "\n");

const students = await import(pathToFileURL(path.join(root, HELPER)).href);
const config = await import(pathToFileURL(path.join(root, "src/lib/config.ts")).href);

const dashboard = source(DASHBOARD);
const table = source(TABLE);
const helper = source(HELPER);

/** Strip comments so documentation text is never mistaken for executable code. */
const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Text of a top-level arrow function inside one of the components. */
const functionBody = (text, name) => {
  const start = text.indexOf(`const ${name} = `);
  assert.ok(start >= 0, `function present: ${name}`);
  const end = text.indexOf("\n  };", start);
  assert.ok(end > start, `function closes: ${name}`);
  return text.slice(start, end);
};

/* =========================
   Harness
   ========================= */

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const fakeClient = () => {
  const calls = [];
  return {
    calls,
    get(url, requestConfig) {
      const gate = deferred();
      calls.push({ url, config: requestConfig, ...gate });
      return gate.promise;
    },
  };
};

const row = (id, overrides = {}) => ({
  _id: id,
  name: `Student ${id}`,
  email: `${id}@example.test`,
  contactNo: 1700000000,
  status: "active",
  isDeleted: false,
  createdAt: "2026-11-01T00:00:00.000Z",
  ...overrides,
});

/** A response envelope that matches the given query. */
const listPayload = (query, overrides = {}) => {
  const pageSize = query.pageSize;
  const total = overrides.total ?? 1;
  const totalPages = overrides.totalPages ?? Math.max(1, Math.ceil(total / pageSize));
  return {
    users: overrides.users ?? [row("a")],
    page: overrides.page ?? query.page,
    pageSize: overrides.pageSize ?? pageSize,
    total,
    totalPages,
    hasMore: overrides.hasMore ?? query.page < totalPages,
    totalPopulation: overrides.totalPopulation ?? 10020,
    filters: {
      search: overrides.search ?? query.search.trim(),
      status: overrides.status ?? (query.status === "all" ? null : query.status),
      accountState: overrides.accountState ?? query.accountState,
    },
    generatedAt: "2026-11-29T10:00:00.000Z",
  };
};

const harness = () => {
  const client = fakeClient();
  const states = [];
  const controller = students.createStudentListController({
    client,
    onChange: (state) => states.push(state),
  });
  return {
    client,
    states,
    controller,
    last: () => states[states.length - 1],
    call: (index = 0) => client.calls[index],
  };
};

const q = (overrides = {}) => ({ ...students.DEFAULT_STUDENT_QUERY, ...overrides });

/** Settle the controller chain until the next request exists. */
const untilCall = async (h, index, limit = 64) => {
  for (let i = 0; i < limit && h.client.calls.length <= index; i += 1) await Promise.resolve();
  assert.ok(h.client.calls.length > index, "call " + index + " was issued");
};

/* =========================
   API contract
   ========================= */

test("endpoint, configured origin and composed URL are the approved ones", () => {
  assert.equal(config.API_BASE, API_ORIGIN);
  assert.equal(students.ADMIN_STUDENTS_PATH, "/api/v1/admin/students");
  assert.equal(students.ADMIN_STUDENTS_URL, `${API_ORIGIN}/api/v1/admin/students`);
});

test("the default query requests page 1 at the default page size and nothing else", async () => {
  const h = harness();
  const query = q();
  const pending = h.controller.request(query);
  assert.equal(h.client.calls.length, 1);
  assert.equal(h.call().url, `${API_ORIGIN}/api/v1/admin/students`);
  assert.deepEqual(h.call().config.params, { page: "1", pageSize: "20" });
  assert.ok(h.call().config.signal, "an AbortSignal is supplied");
  h.call().resolve({ data: listPayload(query) });
  await pending;
});

test("search, status and account state are sent with their backend names", async () => {
  const h = harness();
  const query = q({ search: "  ayesha  ", status: "active", accountState: "blocked", page: 3, pageSize: 30 });
  const pending = h.controller.request(query);
  assert.deepEqual(h.call().config.params, {
    page: "3",
    pageSize: "30",
    search: "ayesha",
    status: "active",
    accountState: "blocked",
  });
  h.call().resolve({ data: listPayload(query, { total: 90, totalPages: 3 }) });
  await pending;
});

test("all-filters and an empty search are omitted, never sent as inert values", () => {
  assert.deepEqual(students.buildStudentListParams(q()), { page: "1", pageSize: "20" });
  assert.deepEqual(
    students.buildStudentListParams(q({ search: "   ", status: "all", accountState: "all" })),
    { page: "1", pageSize: "20" }
  );
});

test("no unsupported or legacy parameter is ever sent", async () => {
  const h = harness();
  const query = q({ search: "x", status: "completed", accountState: "unblocked" });
  const pending = h.controller.request(query);
  const params = h.call().config.params;
  for (const key of ["limit", "role", "mode", "bulk", "sort", "passport", "pageSize2"]) {
    assert.equal(key in params, false, `must not send ${key}`);
  }
  assert.deepEqual(Object.keys(params).sort(), ["accountState", "page", "pageSize", "search", "status"]);
  h.call().resolve({ data: listPayload(query) });
  await pending;
});

test("the UI offers exactly 5/10/20/30 and defaults to 20", () => {
  assert.deepEqual([...students.STUDENT_PAGE_SIZES], [5, 10, 20, 30]);
  assert.equal(students.DEFAULT_STUDENT_PAGE_SIZE, 20);
  assert.equal(students.DEFAULT_STUDENT_QUERY.pageSize, 20);
  assert.equal(students.DEFAULT_STUDENT_QUERY.page, 1);
  assert.equal(students.STUDENT_PAGE_SIZES.includes(100), false, "100 rows is a backend bound, not a UI option");
});

test("invalid query values are refused instead of being rewritten", () => {
  for (const overrides of [
    { page: 0 },
    { page: -1 },
    { page: 1.5 },
    { pageSize: 7 },
    { pageSize: 100 },
    { status: "blocked" },
    { accountState: "checked" },
  ]) {
    assert.throws(
      () => students.buildStudentListParams(q(overrides)),
      students.StudentQueryError,
      `refused: ${JSON.stringify(overrides)}`
    );
  }
});

test("a response is accepted only when its envelope and echoes match the request", () => {
  const query = q({ search: "ayesha", status: "active", accountState: "unblocked" });
  const parsed = students.parseStudentListResponse(listPayload(query), query);
  assert.ok(parsed);
  assert.equal(parsed.page, 1);
  assert.equal(parsed.pageSize, 20);
  assert.equal(parsed.totalPopulation, 10020);
  assert.equal(parsed.filters.search, "ayesha");
  assert.equal(parsed.filters.status, "active");
  assert.equal(parsed.filters.accountState, "unblocked");
  assert.equal(parsed.users.length, 1);
});

test("missing or malformed envelope fields are rejected", () => {
  const query = q();
  const base = listPayload(query);
  const variants = [
    null,
    [],
    "ok",
    {},
    { ...base, users: undefined },
    { ...base, users: "none" },
    { ...base, page: undefined },
    { ...base, page: 0 },
    { ...base, page: 1.5 },
    { ...base, pageSize: undefined },
    { ...base, pageSize: 0 },
    { ...base, total: undefined },
    { ...base, total: -1 },
    { ...base, total: 1.5 },
    { ...base, totalPages: undefined },
    { ...base, totalPages: 0 },
    { ...base, hasMore: undefined },
    { ...base, hasMore: "false" },
    { ...base, totalPopulation: undefined },
    { ...base, totalPopulation: -5 },
    { ...base, filters: undefined },
    { ...base, filters: [] },
    { ...base, generatedAt: undefined },
    { ...base, generatedAt: "not a date" },
    { ...base, users: [{}] },
    { ...base, users: [{ _id: "" }] },
    { ...base, users: [null] },
  ];
  for (const payload of variants) {
    assert.equal(students.parseStudentListResponse(payload, query), null, `rejected: ${JSON.stringify(payload)}`);
  }
});

test("a response for a different page, size or filter than requested is rejected", () => {
  const query = q({ search: "ayesha", status: "active" });
  assert.equal(students.parseStudentListResponse(listPayload(query, { page: 2 }), query), null);
  assert.equal(students.parseStudentListResponse(listPayload(query, { pageSize: 10 }), query), null);
  assert.equal(students.parseStudentListResponse(listPayload(query, { search: "other" }), query), null);
  assert.equal(students.parseStudentListResponse(listPayload(query, { accountState: "blocked" }), query), null);

  const base = listPayload(query);
  const withStatus = (status) => ({ ...base, filters: { ...base.filters, status } });
  assert.equal(students.parseStudentListResponse(withStatus(null), query), null, "an all-status echo is wrong here");
  assert.equal(students.parseStudentListResponse(withStatus("completed"), query), null);
  assert.ok(students.parseStudentListResponse(withStatus("active"), query));
});

test("a page can never contain more rows than it asked for", () => {
  const query = q({ pageSize: 5 });
  const rows = [row("a"), row("b"), row("c"), row("d"), row("e"), row("f")];
  assert.equal(students.parseStudentListResponse(listPayload(query, { users: rows, total: 6 }), query), null);
  assert.ok(
    students.parseStudentListResponse(
      listPayload(query, { users: rows.slice(0, 5), total: 6 }),
      query
    )
  );
});

test("historical row shapes are tolerated", () => {
  const query = q();
  const rows = [
    row("a", { status: undefined }),
    row("b", { status: "blocked" }),
    row("c", { contactNo: "01700-000002" }),
    row("d", { contactNo: undefined }),
    row("e", { isDeleted: 0 }),
    row("f", { isDeleted: "true" }),
    row("g", { createdAt: undefined }),
    { _id: "h" },
  ];
  const parsed = students.parseStudentListResponse(listPayload(query, { users: rows }), query);
  assert.ok(parsed);
  assert.equal(parsed.users.length, rows.length, "no row is dropped or rewritten");
  assert.equal(parsed.users[0].status, undefined);
  assert.equal(parsed.users[2].contactNo, "01700-000002");
});

test("a legitimate empty result is a success, not an error", async () => {
  const h = harness();
  const query = q({ search: "nobody-matches-this" });
  const pending = h.controller.request(query);
  h.call().resolve({
    data: listPayload(query, { users: [], total: 0, totalPages: 1, hasMore: false }),
  });
  const result = await pending;
  assert.ok(result);
  assert.deepEqual(result.users, []);
  assert.equal(result.total, 0);
  assert.equal(result.totalPages, 1);
  assert.equal(h.last().error, null, "an empty page is not a failure");
});

test("large populations are represented exactly from the response metadata", () => {
  for (const totalPopulation of [10020, 50000, 100000, 1000000]) {
    const query = q({ pageSize: 20 });
    const parsed = students.parseStudentListResponse(
      listPayload(query, {
        users: [row("a")],
        total: totalPopulation,
        totalPages: Math.ceil(totalPopulation / 20),
        totalPopulation,
      }),
      query
    );
    assert.ok(parsed, `accepted for ${totalPopulation}`);
    assert.equal(parsed.totalPopulation, totalPopulation);
    assert.equal(parsed.total, totalPopulation);
    assert.equal(parsed.totalPages, Math.ceil(totalPopulation / 20));
    assert.equal(parsed.users.length, 1, "only the requested page is held in memory");
  }
});

test("matching counts and the population are independent of each other", () => {
  const query = q({ search: "x", status: "active" });
  const parsed = students.parseStudentListResponse(
    listPayload(query, { users: [], total: 3, totalPages: 1, totalPopulation: 50000 }),
    query
  );
  assert.ok(parsed);
  assert.equal(parsed.total, 3);
  assert.equal(parsed.totalPopulation, 50000);
});

/* =========================
   Search and filter transitions
   ========================= */

test("the approved debounce window is 400 ms", () => {
  assert.equal(students.SEARCH_DEBOUNCE_MS, 400);
});

test("search input is trimmed, and empty or whitespace-only means no predicate", () => {
  assert.equal(students.normaliseSearchInput("  ayesha "), "ayesha");
  assert.deepEqual(students.validateSearchInput(""), { ok: true, search: "" });
  assert.deepEqual(students.validateSearchInput("     "), { ok: true, search: "" });
  assert.deepEqual(students.validateSearchInput("  ayesha  "), { ok: true, search: "ayesha" });
});

test("search input beyond the backend limit is reported, never truncated", () => {
  assert.equal(students.MAX_SEARCH_LENGTH, 100);
  const exact = "a".repeat(100);
  assert.deepEqual(students.validateSearchInput(exact), { ok: true, search: exact });

  const tooLong = "a".repeat(101);
  const result = students.validateSearchInput(tooLong);
  assert.equal(result.ok, false);
  assert.match(result.message, /100 characters/);
  assert.equal(result.search, undefined, "no shortened term is produced");
});

test("control characters in a search term are refused", () => {
  const result = students.validateSearchInput("ayesha\u0007");
  assert.equal(result.ok, false);
  assert.match(result.message, /control characters/);
});

test("a search transition applies the term and the page reset together", () => {
  const query = q({ search: "", status: "active", accountState: "blocked", page: 7, pageSize: 30 });
  const transition = students.resolveSearchTransition("  new term ", query);
  assert.equal(transition.ok, true);
  assert.deepEqual(transition.query, {
    search: "new term",
    status: "active",
    accountState: "blocked",
    page: 1,
    pageSize: 30,
  });
});

test("clearing the search returns to the unfiltered first page", () => {
  const query = q({ search: "ayesha", page: 4 });
  const transition = students.resolveSearchTransition("   ", query);
  assert.equal(transition.ok, true);
  assert.equal(transition.query.search, "");
  assert.equal(transition.query.page, 1);
});

test("an invalid search never mutates the query", () => {
  const query = q({ search: "ayesha", page: 2 });
  const transition = students.resolveSearchTransition("a".repeat(101), query);
  assert.equal(transition.ok, false);
  assert.equal(transition.query, undefined, "no query is produced for an invalid term");
});

test("status and account-state changes reset to page 1 and preserve the other filters", () => {
  const query = q({ search: "ayesha", status: "all", accountState: "all", page: 5, pageSize: 30 });

  const byStatus = students.withStatus(query, "completed");
  assert.equal(byStatus.status, "completed");
  assert.equal(byStatus.page, 1);
  assert.equal(byStatus.search, "ayesha");
  assert.equal(byStatus.accountState, "all");
  assert.equal(byStatus.pageSize, 30);

  const byState = students.withAccountState(query, "blocked");
  assert.equal(byState.accountState, "blocked");
  assert.equal(byState.page, 1);
  assert.equal(byState.search, "ayesha");
  assert.equal(byState.status, "all");
});

test("a page-size change resets to page 1 and keeps search and filters", () => {
  const query = q({ search: "x", status: "checked", accountState: "unblocked", page: 6, pageSize: 5 });
  const resized = students.withPageSize(query, 30);
  assert.equal(resized.pageSize, 30);
  assert.equal(resized.page, 1);
  assert.equal(resized.search, "x");
  assert.equal(resized.status, "checked");
  assert.equal(resized.accountState, "unblocked");
});

test("a page change keeps the effective query and never goes below page 1", () => {
  const query = q({ search: "x", status: "active", page: 1 });
  assert.equal(students.withPage(query, 2).page, 2);
  assert.equal(students.withPage(query, 0).page, 1);
  assert.equal(students.withPage(query, -3).page, 1);
  assert.equal(students.withPage(query, 2).search, "x");
  assert.equal(students.withPage(query, 2).status, "active");
});

test("combined search, status and account state produce one coherent parameter set", () => {
  let query = q();
  query = students.withStatus(query, "active");
  query = students.withAccountState(query, "unblocked");
  const transition = students.resolveSearchTransition("01700", query);
  assert.equal(transition.ok, true);
  assert.deepEqual(students.buildStudentListParams(transition.query), {
    page: "1",
    pageSize: "20",
    search: "01700",
    status: "active",
    accountState: "unblocked",
  });
});

test("passport number is not a search dimension", () => {
  // The backend searches name/email/transactionId/contactNo only (DEC-021); the
  // client must not add a field, so the parameter set has exactly one search key.
  const params = students.buildStudentListParams(q({ search: "passport" }));
  assert.deepEqual(Object.keys(params).filter((key) => key === "search"), ["search"]);
  assert.equal(students.ADMIN_STUDENTS_PATH.includes("passport"), false);
  assert.equal(/passportNumber\s*\)/.test(codeOnly(helper)), false);
});

/* =========================
   Pagination behaviour
   ========================= */

test("page 2 is requested and rendered directly, without additional slicing", async () => {
  const h = harness();
  const query = q({ page: 2, pageSize: 20 });
  const pending = h.controller.request(query);
  assert.equal(h.call().config.params.page, "2");

  const rows = Array.from({ length: 20 }, (_, index) => row(`s${index}`));
  h.call().resolve({ data: listPayload(query, { users: rows, total: 45, totalPages: 3 }) });
  const result = await pending;

  assert.equal(result.users.length, 20, "the whole server page is used");
  assert.equal(result.page, 2);
  assert.equal(result.total, 45);
  assert.equal(result.hasMore, true);
});

test("the last page reports hasMore false", () => {
  const query = q({ page: 3, pageSize: 20 });
  const parsed = students.parseStudentListResponse(
    listPayload(query, { users: [row("a")], total: 41, totalPages: 3, hasMore: false }),
    query
  );
  assert.ok(parsed);
  assert.equal(parsed.hasMore, false);
  assert.equal(parsed.totalPages, 3);
});

test("an out-of-range page is corrected once using the returned totalPages", async () => {
  const h = harness();
  const query = q({ page: 9, pageSize: 20 });
  const pending = h.controller.request(query);

  h.call(0).resolve({ data: listPayload(query, { users: [], total: 41, totalPages: 3 }) });
  // The controller must not publish the impossible page.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h.client.calls.length, 2, "one correction request");
  assert.equal(h.call(1).config.params.page, "3");

  h.call(1).resolve({
    data: listPayload({ ...query, page: 3 }, { users: [row("a")], total: 41, totalPages: 3 }),
  });
  const result = await pending;

  assert.equal(result.page, 3);
  assert.equal(result.total, 41);
  assert.equal(h.last().error, null);
  assert.equal(h.client.calls.length, 2, "no correction loop");
  assert.equal(h.controller.matchesServed({ ...query, page: 3 }), true);
});

test("page 1 is the valid answer for an empty population, so no correction is made", async () => {
  const h = harness();
  const query = q({ page: 1, search: "nobody" });
  const pending = h.controller.request(query);
  h.call(0).resolve({
    data: listPayload(query, { users: [], total: 0, totalPages: 1, hasMore: false }),
  });
  const result = await pending;
  assert.equal(h.client.calls.length, 1);
  assert.equal(result.page, 1);
  assert.equal(result.total, 0);
});

test("a second out-of-range answer is corrected to page 1 and never published as an impossible page", async () => {
  const h = harness();
  const query = q({ page: 9, pageSize: 20 });
  const pending = h.controller.request(query);

  h.call(0).resolve({ data: listPayload(query, { users: [], total: 41, totalPages: 3 }) });
  await untilCall(h, 1);
  assert.equal(h.client.calls.length, 2, "one automatic correction");
  assert.equal(h.call(1).config.params.page, "3");

  // The population shrank again before the corrected page could be served.
  h.call(1).resolve({
    data: listPayload({ ...query, page: 3 }, { users: [], total: 21, totalPages: 2 }),
  });
  await untilCall(h, 2);
  assert.equal(h.client.calls.length, 3, "the bounded second correction");
  assert.equal(h.call(2).config.params.page, "1", "page 1 is always valid");

  h.call(2).resolve({
    data: listPayload({ ...query, page: 1 }, { users: [row("a")], total: 21, totalPages: 2 }),
  });
  const result = await pending;

  assert.equal(h.client.calls.length, 3, "no further correction is possible");
  assert.equal(result.page, 1, "the impossible page was never published");
  assert.equal(h.last().error, null);
  assert.equal(h.last().notice, students.PAGE_OUT_OF_RANGE_NOTICE, "the fallback is visible");
  assert.equal(h.controller.matchesServed({ ...query, page: 1 }), true);
});

test("a filtered query keeps the population count while the matching count shrinks", async () => {
  const h = harness();
  const query = q({ status: "active", pageSize: 20 });
  const pending = h.controller.request(query);
  h.call(0).resolve({
    data: listPayload(query, { users: [row("a")], total: 120, totalPages: 6, totalPopulation: 10020 }),
  });
  const result = await pending;
  assert.equal(result.total, 120);
  assert.equal(result.totalPopulation, 10020);
});

/* =========================
   Request lifecycle
   ========================= */

test("a request starts in loading state and ends with a result", async () => {
  const h = harness();
  assert.deepEqual(h.states, []);
  const query = q();
  const pending = h.controller.request(query);
  assert.equal(h.last().loading, true);
  assert.equal(h.last().result, null);
  assert.equal(h.last().error, null);

  h.call().resolve({ data: listPayload(query) });
  const result = await pending;
  assert.ok(result);
  assert.equal(h.last().loading, false);
  assert.equal(h.last().error, null);
  assert.equal(h.last().result.total, 1);
});

test("a failed request surfaces an error and no rows", async () => {
  const h = harness();
  const pending = h.controller.request(q());
  h.call().reject(new Error("Network Error"));
  const result = await pending;
  assert.equal(result, null);
  assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);
  assert.equal(h.last().result, null);
  assert.equal(h.last().loading, false);
  assert.equal(/Network Error/.test(JSON.stringify(h.last())), false, "transport detail never surfaces");
});

test("a malformed response is an error, never an empty page", async () => {
  for (const data of [{}, { users: [], page: 1 }, "not json", null]) {
    const h = harness();
    const query = q();
    const pending = h.controller.request(query);
    h.call().resolve({ data });
    const result = await pending;
    assert.equal(result, null);
    assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);
    assert.equal(h.last().result, null, "no fabricated empty result");
  }
});

test("server error bodies are not exposed", async () => {
  const h = harness();
  const pending = h.controller.request(q());
  const error = new Error("Request failed with status code 500");
  error.response = { status: 500, data: { message: "internal", token: "abc", stack: "secret" } };
  h.call().reject(error);
  await pending;
  assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);
  assert.equal(/secret|abc|500/.test(h.last().error), false);
});

test("retry re-issues the same query and clears the error", async () => {
  const h = harness();
  const query = q({ search: "ayesha", page: 2 });
  const first = h.controller.request(query);
  h.call(0).reject(new Error("boom"));
  await first;
  assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);
  assert.equal(h.controller.matchesServed(query), false, "a failed query is not 'served'");

  const second = h.controller.retry();
  assert.equal(h.client.calls.length, 2);
  assert.deepEqual(h.call(1).config.params, h.call(0).config.params);
  assert.equal(h.last().error, null, "the stale error is cleared while retrying");
  h.call(1).resolve({ data: listPayload(query, { total: 40, totalPages: 2 }) });
  await second;
  assert.equal(h.last().error, null);
});

test("a new request aborts the one in flight", async () => {
  const h = harness();
  const first = h.controller.request(q({ page: 1 }));
  const firstCall = h.call(0);
  assert.equal(firstCall.config.signal.aborted, false);

  const second = h.controller.request(q({ page: 2 }));
  assert.equal(firstCall.config.signal.aborted, true);
  assert.equal(h.call(1).config.signal.aborted, false);

  firstCall.resolve({ data: listPayload(q({ page: 1 })) });
  h.call(1).resolve({ data: listPayload(q({ page: 2 }), { users: [row("b")], total: 40, totalPages: 2 }) });
  await Promise.all([first, second]);

  assert.equal(h.last().result.page, 2);
});

test("a slow earlier response cannot overwrite a newer query", async () => {
  const h = harness();
  const older = q({ search: "old" });
  const newer = q({ search: "new" });

  const first = h.controller.request(older);
  const second = h.controller.request(newer);

  h.call(1).resolve({ data: listPayload(newer, { users: [row("new")] }) });
  await second;
  const afterNewer = h.last();

  h.call(0).resolve({ data: listPayload(older, { users: [row("old")] }) });
  await first;

  assert.deepEqual(h.last(), afterNewer, "the late response changed nothing");
  assert.equal(h.last().result.users[0]._id, "new");
});

test("an older request's completion does not clear a newer request's loading flag", async () => {
  const h = harness();
  const first = h.controller.request(q({ search: "old" }));
  const second = h.controller.request(q({ search: "new" }));

  h.call(0).resolve({ data: listPayload(q({ search: "old" })) });
  await first;
  assert.equal(h.last().loading, true, "still loading the newer query");

  h.call(1).resolve({ data: listPayload(q({ search: "new" })) });
  await second;
  assert.equal(h.last().loading, false);
});

test("an older failure cannot raise an error over newer rows", async () => {
  const h = harness();
  const first = h.controller.request(q({ search: "old" }));
  const second = h.controller.request(q({ search: "new" }));

  h.call(1).resolve({ data: listPayload(q({ search: "new" })) });
  await second;
  const afterNewer = h.last();

  h.call(0).reject(new Error("late failure"));
  await first;
  assert.equal(h.last().error, null);
  assert.deepEqual(h.last(), afterNewer);
});

test("rapid query changes end on the final query only", async () => {
  const h = harness();
  const a = h.controller.request(q({ search: "a" }));
  const b = h.controller.request(q({ search: "ab", page: 1 }));
  const c = h.controller.request(q({ search: "abc", status: "active" }));

  assert.equal(h.client.calls.length, 3);
  assert.equal(h.call(0).config.signal.aborted, true);
  assert.equal(h.call(1).config.signal.aborted, true);
  assert.equal(h.call(2).config.signal.aborted, false);

  h.call(2).resolve({ data: listPayload(q({ search: "abc", status: "active" })) });
  await c;
  h.call(1).resolve({ data: listPayload(q({ search: "ab", page: 1 })) });
  await b;
  h.call(0).resolve({ data: listPayload(q({ search: "a" })) });
  await a;

  assert.equal(h.last().result.filters.search, "abc");
  assert.equal(h.last().result.filters.status, "active");
});

test("a mutation refresh re-reads the current query without replaying the mutation", async () => {
  const h = harness();
  const query = q({ status: "active", page: 1 });
  const first = h.controller.request(query);
  h.call(0).resolve({ data: listPayload(query, { users: [row("a")], total: 1 }) });
  await first;

  const refreshed = h.controller.refresh();
  assert.equal(h.client.calls.length, 2, "exactly one refresh request");
  assert.deepEqual(h.call(1).config.params, h.call(0).config.params, "the same query is re-read");
  assert.equal(
    h.client.calls.every((call) => typeof call.config.params === "object"),
    true,
    "refresh only issues the read request"
  );
  h.call(1).resolve({ data: listPayload(query, { users: [row("b")], total: 1 }) });
  const result = await refreshed;
  assert.equal(result.users[0]._id, "b");
});

test("an older in-flight response cannot overwrite a refreshed result", async () => {
  const h = harness();
  const query = q();
  const first = h.controller.request(query);
  const refreshed = h.controller.refresh();

  h.call(1).resolve({ data: listPayload(query, { users: [row("after-refresh")] }) });
  await refreshed;
  h.call(0).resolve({ data: listPayload(query, { users: [row("before-refresh")] }) });
  await first;

  assert.equal(h.last().result.users[0]._id, "after-refresh");
});

test("a refresh that fails leaves the mutation success intact and is retryable", async () => {
  const h = harness();
  const query = q();
  const first = h.controller.request(query);
  h.call(0).resolve({ data: listPayload(query) });
  await first;

  const refreshed = h.controller.refresh();
  h.call(1).reject(new Error("refresh failed"));
  await refreshed;
  assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);

  const retried = h.controller.retry();
  assert.equal(h.client.calls.length, 3, "retry only re-reads; nothing is replayed");
  assert.deepEqual(h.call(2).config.params, h.call(0).config.params);
  h.call(2).resolve({ data: listPayload(query) });
  await retried;
  assert.equal(h.last().error, null);
});

test("cancel aborts and silences a late resolution or rejection", async () => {
  const h = harness();
  const pending = h.controller.request(q());
  const call = h.call(0);
  const emitted = h.states.length;

  h.controller.cancel();
  assert.equal(call.config.signal.aborted, true);

  call.reject(Object.assign(new Error("canceled"), { name: "CanceledError" }));
  await pending;
  assert.equal(h.states.length, emitted, "nothing is emitted after cancel");

  const h2 = harness();
  const pending2 = h2.controller.request(q());
  h2.controller.cancel();
  h2.call(0).resolve({ data: listPayload(q()) });
  await pending2;
  assert.equal(h2.last().result, null, "a response after cancel is ignored");
});

test("a request can still be issued after a cancel (Strict Mode remount)", async () => {
  const h = harness();
  const first = h.controller.request(q());
  h.controller.cancel();
  h.call(0).resolve({ data: listPayload(q()) });
  await first;

  const second = h.controller.request(q());
  assert.equal(h.client.calls.length, 2, "the remounted effect fetches again");
  h.call(1).resolve({ data: listPayload(q()) });
  await second;
  assert.equal(h.last().result.total, 1);
});

test("matchesServed is true only for a query the controller already answered", async () => {
  const h = harness();
  const query = q({ page: 2 });
  assert.equal(h.controller.matchesServed(query), false);
  const pending = h.controller.request(query);
  h.call(0).resolve({ data: listPayload(query, { total: 40, totalPages: 2 }) });
  await pending;
  assert.equal(h.controller.matchesServed(query), true);
  assert.equal(h.controller.matchesServed(q({ page: 3 })), false);
  assert.equal(h.controller.matchesServed(q({ search: "other" })), false);
});

test("one request produces exactly one call: no loop, no polling", async () => {
  const h = harness();
  const pending = h.controller.request(q());
  h.call(0).resolve({ data: listPayload(q()) });
  await pending;
  assert.equal(h.client.calls.length, 1);
  assert.equal(h.states.length, 2, "loading, then the result");
});

/* =========================
   Dashboard wiring (source assertions)
   ========================= */

test("the dashboard uses the shared client and the students helper", () => {
  assert.match(dashboard, /import http from "@\/lib\/http";/);
  assert.match(dashboard, /createStudentListController\(\{/);
  assert.match(dashboard, /client: http,/);
  assert.match(dashboard, /from "@\/lib\/adminStudents";/);
  assert.equal(dashboard.includes("/api/v1/admin/students"), false, "the endpoint lives in one place");
  assert.equal(/localStorage|sessionStorage/.test(dashboard), false);
  assert.equal(/axios\.create/.test(dashboard), false);
});

test("no active legacy bulk request remains in the dashboard or the table", () => {
  for (const text of [codeOnly(dashboard), codeOnly(table)]) {
    assert.equal(text.includes("/api/v1/admin/users"), false, "the legacy endpoint is no longer called");
    assert.equal(/limit:\s*1000/.test(text), false);
    assert.equal(/limit:/.test(text), false, "no limit parameter is sent at all");
    assert.equal(/role:\s*"user"/.test(text), false);
  }
});

test("the table no longer filters, slices or paginates locally", () => {
  const code = codeOnly(table);
  assert.equal(/filteredUsers/.test(code), false);
  assert.equal(/currentUsers/.test(code), false);
  assert.equal(/\b(users|rows|filteredUsers|currentUsers)\.slice\(/.test(code), false, "no local page slicing");
  assert.equal(/useMemo/.test(code), false);
  assert.equal(/setCurrentPage|setUsersPerPage|setStatusFilter|setSearchTerm|setActionFilter/.test(code), false);
  assert.equal(/rows\.length === 0/.test(code), true, "the empty state uses the server page only");
  assert.equal(/users\s*\.filter\(/.test(code), false, "no second client-side filtering pass");
});

test("the table renders the rows it is given, not a page of them", () => {
  assert.match(table, /\{!loading &&\s*\n\s*!error &&\s*\n\s*rows\.map\(/);
  assert.match(table, /rows: StudentRow\[\];/);
  assert.match(table, /total: number;/);
  assert.match(table, /totalPopulation: number;/);
  assert.match(table, /totalPages: number;/);
  assert.match(table, /hasMore: boolean;/);
});

test("population figures come from server metadata, never from the row array", () => {
  const code = codeOnly(dashboard);
  assert.match(code, /const total = listState\.result \? listState\.result\.total : 0;/);
  assert.match(code, /const totalPopulation = listState\.result \? listState\.result\.totalPopulation : 0;/);
  assert.match(code, /const totalPages = listState\.result \? listState\.result\.totalPages : 1;/);
  assert.equal(/rows\.length\s*\*|\.length\s*\/\s*pageSize/.test(code), false, "no local page arithmetic");
  assert.equal(/Math\.ceil/.test(code), false, "the server owns totalPages");
});

test("loading, empty and error states are mutually exclusive in the table", () => {
  const code = codeOnly(table);
  assert.match(code, /\{loading && \(/);
  assert.match(code, /\{!loading && error && \(/);
  assert.match(code, /\{!loading && !error && rows\.length === 0 && \(/);
  assert.match(code, /\{!loading &&\s*\n\s*!error &&\s*\n\s*rows\.map\(/);
  assert.match(code, /Loading students/);
  assert.match(code, /No users match your filters/);
  assert.match(code, /onClick=\{onRetry\}/);
});

test("pagination controls follow the server metadata and block double clicks", () => {
  assert.match(table, /onClick=\{\(\) => onPageChange\(query\.page - 1\)\}/);
  assert.match(table, /disabled=\{loading \|\| query\.page <= 1\}/);
  assert.match(table, /onClick=\{\(\) => onPageChange\(query\.page \+ 1\)\}/);
  assert.match(table, /disabled=\{loading \|\| !hasMore\}/);
  assert.match(table, /Page \{query\.page\} \/ \{totalPages\}/);
  assert.match(table, /\{STUDENT_PAGE_SIZES\.map/);
});

test("the search box is debounced and never resets the page separately", () => {
  assert.match(dashboard, /SEARCH_DEBOUNCE_MS/);
  assert.match(dashboard, /setTimeout\(\(\) => \{/);
  assert.match(dashboard, /resolveSearchTransition\(searchInput, queryRef\.current\)/);
  assert.match(dashboard, /setSearch\(transition\.query\.search\);\s*\n\s*setPage\(transition\.query\.page\);/);
  assert.match(dashboard, /clearTimeout\(timer\)/);
  assert.equal(/onChange=\{\(e\) => setSearch\(/.test(dashboard), false, "typing does not issue a query");
});

test("filter changes reset the page in the same handler", () => {
  const statusHandler = functionBody(dashboard, "handleStatusChange");
  assert.match(statusHandler, /setStatus\(value\);/);
  assert.match(statusHandler, /setPage\(1\);/);

  const stateHandler = functionBody(dashboard, "handleAccountStateChange");
  assert.match(stateHandler, /setAccountState\(value\);/);
  assert.match(stateHandler, /setPage\(1\);/);

  const sizeHandler = functionBody(dashboard, "handlePageSizeChange");
  assert.match(sizeHandler, /setPageSize\(size\);/);
  assert.match(sizeHandler, /setPage\(1\);/);
});

test("the list request follows one memoised query and skips an already-served correction", () => {
  const code = codeOnly(dashboard);
  assert.match(code, /const query = useMemo<StudentListQuery>\(/);
  assert.match(code, /\[search, status, accountState, page, pageSize\]/);
  assert.match(code, /if \(listController\.matchesServed\(query\)\) return;/);
  assert.match(code, /\}, \[listController, query\]\);/);
});

test("a corrected page is adopted without issuing a duplicate request", () => {
  const code = codeOnly(dashboard);
  assert.match(code, /setPage\(\(current\) => \(served\.page !== current \? served\.page : current\)\)/);
  assert.equal(/setPage\(served\.page\)/.test(code), false, "no unconditional page write");
});

/* =========================
   Statistics compatibility
   ========================= */

test("table interactions cannot trigger a statistics request", () => {
  const listEffectStart = dashboard.indexOf("/* -------- List request:");
  const listEffectEnd = dashboard.indexOf("/* -------- Statistics handlers");
  assert.ok(listEffectStart > 0 && listEffectEnd > listEffectStart);
  const listBlock = dashboard.slice(listEffectStart, listEffectEnd);
  assert.equal(/statsController/.test(listBlock), false, "the list effect never touches statistics");
  assert.equal(/setSelectedDate|setSelectedMonthKey/.test(listBlock), false);

  const requestCalls = dashboard.match(/listController\.(request|retry|refresh)\(/g) || [];
  assert.equal(requestCalls.length, 3, "one request effect, one retry, one mutation refresh");
  assert.equal(/setInterval/.test(dashboard), false, "no polling");
});

test("the statistics controller keeps its own state and validation", () => {
  assert.match(dashboard, /createAdminStatsController\(\{ client: http, onChange: setStatsState \}\)/);
  assert.match(dashboard, /initialAdminStatsState\(\)/);
  assert.match(dashboard, /ADMIN_STATS_ERROR_MESSAGE/);
  assert.match(dashboard, /localDateFromCalendarDayKey\(initial\.dayKey\)/);
  assert.match(dashboard, /monthLabelFromKey\(/);
  assert.equal(/buildBuckets|getCreatedDate|objectIdToDate|monthMap|dayMap/.test(codeOnly(dashboard)), false);
  assert.equal(dashboard.includes("adminStats"), true);
});

test("the two request lifecycles are independent modules with independent state", () => {
  assert.equal(students.ADMIN_STUDENTS_URL.endsWith("/admin/students"), true);
  // The list module must not import the statistics module or vice versa.
  assert.equal(/from "@\/lib\/adminStats"/.test(codeOnly(helper)), false);
  assert.equal(/from "@\/lib\/adminStudents"/.test(codeOnly(source(STATS_HELPER))), false);
  assert.match(dashboard, /const \[statsState, setStatsState\]/);
  assert.match(dashboard, /const \[listState, setListState\]/);
});

test("a verified zero is identified, and a retained figure after a failed refresh is labelled stale", () => {
  assert.match(dashboard, /const cardNote = \(value: number \| null, retrieved: boolean\): string \| null =>/);
  assert.match(dashboard, /if \(statsState\.error\) return "Last successful value";/);
  assert.match(dashboard, /if \(value === 0\) return "Verified 0";/);
  assert.match(dashboard, /\{dayNote && \(/);
  assert.match(dashboard, /\{monthNote && \(/);
  assert.match(dashboard, /\{totalNote && \(/);
  // The shared chart's own zero handling is untouched (LUM-I60 owns it).
  const chart = codeOnly(source("src/components/DonutChart.tsx"));
  assert.match(chart, /completedCount \?\? 0/);
  assert.match(chart, /safeCompletedCount > 0 \? `\$\{safeCompletedCount\} \$\{label\}` : "No Data"/);
});

test("KPI labels, cards and the calendar pickers are unchanged", () => {
  assert.match(dashboard, /Booking Requests by Date/);
  assert.match(dashboard, /Total Users/);
  assert.match(dashboard, /\{monthLabel \? `\$\{monthLabel\} Booking Requests` : "Monthly Booking Requests"\}/);
  assert.match(dashboard, /selected=\{selectedDate\}/);
  assert.match(dashboard, /selected=\{selectedMonthKey \? localDateFromCalendarMonthKey\(selectedMonthKey\) : null\}/);
  assert.equal(/Total Students|Students by Date/.test(dashboard), false);
});

/* =========================
   Management actions (source assertions)
   ========================= */

test("the existing management endpoints are unchanged", () => {
  assert.match(table, /http\.put\(`\$\{API_BASE\}\/api\/v1\/user\/block\/\$\{userId\}`, \{/);
  assert.match(table, /http\.put\(`\$\{API_BASE\}\/api\/v1\/user\/status\/\$\{_id\}`, \{/);
  // P1-H-C1: the save writes to the student captured when the save started, not
  // to whoever happens to be selected when the request resolves.
  assert.match(table, /http\.put\(\s*\n\s*`\$\{API_BASE\}\/api\/v1\/user\/update-multiple\/\$\{targetUserId\}`/);
  assert.match(table, /`\$\{API_BASE\}\/api\/v1\/user\/update-one\/\$\{targetUserId\}`/);
  assert.match(table, /http\.get\(`\$\{API_BASE\}\/api\/v1\/user\/\$\{userId\}`\)/);
  assert.equal(/api\/v1\/admin\/students/.test(codeOnly(table)), false, "the table does not call the list endpoint itself");
});

test("a confirmed mutation triggers the refresh callback; a failure does not", () => {
  const block = functionBody(table, "onToggleBlockUser");
  const blockSuccess = block.indexOf("refreshAfterMutation()");
  const blockCatch = block.indexOf("catch (error)");
  assert.ok(blockSuccess > 0, "the success path refreshes");
  assert.ok(blockCatch > blockSuccess, "the refresh sits in the success path, before any catch");

  const status = functionBody(table, "onChangeStatus");
  const statusSuccess = status.indexOf("refreshAfterMutation()");
  const statusCatch = status.indexOf("catch (error: any)");
  assert.ok(statusSuccess > 0);
  assert.ok(statusCatch > statusSuccess);

  const save = functionBody(table, "saveAllData");
  assert.match(save, /let mutated = false;/);
  assert.match(save, /mutated = true;/);
  assert.match(save, /if \(mutated\) refreshAfterMutation\(\);/);

  // P1-H-C1 wraps the callback so the modal can tell an absence caused by this
  // mutation from any other read. The dashboard wiring is unchanged.
  const refresh = codeOnly(functionBody(table, "refreshAfterMutation"));
  assert.match(refresh, /onMutationSuccess\(\);/);
});

test("the refresh callback re-reads the query and retry never replays a mutation", () => {
  const mutationHandler = functionBody(dashboard, "handleMutationSuccess");
  assert.match(mutationHandler, /listController\.refresh\(\)/);
  assert.equal(/http\.(put|post|delete)/.test(mutationHandler), false);

  const retryHandler = functionBody(dashboard, "handleRetryList");
  assert.match(retryHandler, /listController\.retry\(\)/);
  assert.equal(/http\.(put|post|delete)/.test(retryHandler), false);
});

test("the details modal still exposes the existing fields", () => {
  for (const label of [
    "Name:",
    "Email:",
    "Phone:",
    "Passport No:",
    "Transaction ID:",
    "Purchased:",
    "Booked:",
    "Remaining:",
    "Status:",
  ]) {
    assert.equal(table.includes(label), true, `modal field preserved: ${label}`);
  }
  // P1-G: the details request now carries the identity ticket, so only the
  // selection that owns the modal may publish. The field set above is unchanged.
  assert.match(table, /fetchUserMockData\(user\._id, detailsTicket\.current\)/);
});

test("only the Admin dashboard consumes TableAdmin", () => {
  const consumers = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;
      if (source(path.relative(root, full)).includes("@/components/tableAdmin")) {
        consumers.push(path.relative(root, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(path.join(root, "src"));
  assert.deepEqual(consumers, [DASHBOARD], "no standalone mode has to be preserved");
});

test("BDM, Teacher and the shared chart are untouched by the list migration", () => {
  for (const relativePath of [
    "src/app/(withBDM)/bdm/dashboard/page.tsx",
    "src/app/(withTEACHER)/teacher/dashboard/page.tsx",
    "src/components/tableBDM.tsx",
    "src/components/DonutChart.tsx",
  ]) {
    const text = source(relativePath);
    assert.equal(text.includes("adminStudents"), false, `${relativePath} does not import the Admin helper`);
    assert.equal(text.includes("admin/students"), false, `${relativePath} does not call the Admin endpoint`);
  }
});
