// P1-E — Admin dashboard statistics integration.
//
// Class C: the real TypeScript module is loaded through the repository's
// TypeScript source loader and executed in Node. There is no browser, no
// network and no React renderer involved; DOM/rendering behaviour is asserted
// from source text and is labelled as a source assertion.
//
// The statistics module is loaded from `src/lib/adminStats.ts`, which itself
// imports the configured API origin from `src/lib/config.ts`, so the endpoint
// and origin assertions exercise the shipped code rather than a copy.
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
const HELPER = "src/lib/adminStats.ts";

const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const source = (relativePath) => read(relativePath).replace(/\r\n/g, "\n");

const stats = await import(pathToFileURL(path.join(root, HELPER)).href);
const config = await import(pathToFileURL(path.join(root, "src/lib/config.ts")).href);

const dashboard = source(DASHBOARD);
const helper = source(HELPER);
/** Strip comments so documentation text is never mistaken for executable code. */
const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Text between two markers, used to scope wiring assertions to one effect. */
const between = (text, startMarker, endMarker) => {
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker);
  assert.ok(start >= 0, `marker present: ${startMarker}`);
  assert.ok(end > start, `marker present after start: ${endMarker}`);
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

/** Records every call and lets the test settle it explicitly. */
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

const statsPayload = (overrides = {}) => ({
  totalStudents: 50000,
  day: { date: "2026-11-29", count: 42, timeZone: "Asia/Dhaka" },
  month: { month: "2026-11", count: 310, timeZone: "Asia/Dhaka" },
  generatedAt: "2026-11-29T10:00:00.000Z",
  ...overrides,
});

const payloadFor = (dateKey, monthKey, counts = {}) =>
  statsPayload({
    day: { date: dateKey, count: counts.dayCount ?? 11, timeZone: "Asia/Dhaka" },
    month: { month: monthKey, count: counts.monthCount ?? 22, timeZone: "Asia/Dhaka" },
    totalStudents: counts.totalStudents ?? 50000,
  });

const harness = () => {
  const client = fakeClient();
  const states = [];
  const controller = stats.createAdminStatsController({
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

/* =========================
   Statistics contract
   ========================= */

test("endpoint, configured origin and composed URL are the approved ones", () => {
  assert.equal(config.API_BASE, API_ORIGIN, "API origin comes from NEXT_PUBLIC_API_BASE_URL");
  assert.equal(stats.ADMIN_STATS_PATH, "/api/v1/admin/students/stats");
  assert.equal(stats.ADMIN_STATS_URL, `${API_ORIGIN}/api/v1/admin/students/stats`);
  assert.equal(stats.ADMIN_STATS_TIME_ZONE, "Asia/Dhaka");
});

test("a request sends exactly the supported date and month parameters", async () => {
  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-11");
  assert.equal(h.client.calls.length, 1);
  assert.equal(h.call().url, `${API_ORIGIN}/api/v1/admin/students/stats`);
  assert.deepEqual(Object.keys(h.call().config.params).sort(), ["date", "month"]);
  assert.equal(h.call().config.params.date, "2026-11-29");
  assert.equal(h.call().config.params.month, "2026-11");
  assert.ok(h.call().config.signal, "an AbortSignal is supplied");
  h.call().resolve({ data: payloadFor("2026-11-29", "2026-11") });
  await pending;
});

test("the initial request omits both parameters so the server applies Dhaka defaults", async () => {
  const h = harness();
  const pending = h.controller.request(null, null);
  assert.deepEqual(h.call().config.params, {});
  assert.equal("date" in h.call().config.params, false);
  assert.equal("month" in h.call().config.params, false);
  h.call().resolve({ data: payloadFor("2026-11-29", "2026-11") });
  await pending;
  assert.equal(h.client.calls.length, 1, "exactly one initial request");
});

test("empty selections are omitted, never sent as empty strings", async () => {
  const h = harness();
  const pending = h.controller.request("", "");
  assert.deepEqual(h.call().config.params, {});
  h.call().resolve({ data: payloadFor("2026-11-29", "2026-11") });
  await pending;

  const h2 = harness();
  const pending2 = h2.controller.request(null, "2026-03");
  assert.deepEqual(h2.call().config.params, { month: "2026-03" });
  h2.call().resolve({ data: payloadFor("2026-11-29", "2026-03") });
  await pending2;

  const h3 = harness();
  const pending3 = h3.controller.request("2026-03-05", null);
  assert.deepEqual(h3.call().config.params, { date: "2026-03-05" });
  h3.call().resolve({ data: payloadFor("2026-03-05", "2026-11") });
  await pending3;
});

test("no unsupported parameter is ever sent", async () => {
  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-11");
  const params = h.call().config.params;
  for (const key of [
    "search",
    "status",
    "accountState",
    "page",
    "pageSize",
    "limit",
    "role",
    "sort",
    "q",
    "blocked",
  ]) {
    assert.equal(key in params, false, `must not send ${key}`);
  }
  h.call().resolve({ data: payloadFor("2026-11-29", "2026-11") });
  await pending;
});

test("a malformed calendar key is refused before any request is made", async () => {
  const h = harness();
  const result = await h.controller.request("2026-02-30", "2026-11");
  assert.equal(result, null);
  assert.equal(h.client.calls.length, 0, "no HTTP call for an impossible selection");
  assert.equal(h.last().error, stats.ADMIN_STATS_ERROR_MESSAGE);
  assert.equal(h.last().stats, null);

  const h2 = harness();
  await h2.controller.request("2026-11-29", "2026-13");
  assert.equal(h2.client.calls.length, 0);
  assert.equal(h2.last().error, stats.ADMIN_STATS_ERROR_MESSAGE);
});

test("all three counts map from the response, not from any row array", async () => {
  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-11");
  h.call().resolve({
    data: statsPayload({
      totalStudents: 10020,
      day: { date: "2026-11-29", count: 37, timeZone: "Asia/Dhaka" },
      month: { month: "2026-11", count: 281, timeZone: "Asia/Dhaka" },
    }),
  });
  const parsed = await pending;
  assert.equal(parsed.totalStudents, 10020);
  assert.equal(parsed.dayCount, 37);
  assert.equal(parsed.dayKey, "2026-11-29");
  assert.equal(parsed.monthCount, 281);
  assert.equal(parsed.monthKey, "2026-11");
  assert.equal(h.last().error, null);
  assert.equal(h.last().loading, false);
});

test("population counts above the legacy 10 000 ceiling are displayed unchanged", async () => {
  for (const totalStudents of [10000, 10001, 10020, 50000, 100000]) {
    const parsed = stats.parseAdminStats(
      statsPayload({ totalStudents, day: { date: "2026-11-29", count: 0, timeZone: "Asia/Dhaka" } })
    );
    assert.ok(parsed, `payload accepted for ${totalStudents}`);
    assert.equal(parsed.totalStudents, totalStudents);
  }
});

test("legitimate zero counts are preserved and are not treated as an error", async () => {
  const parsed = stats.parseAdminStats(
    statsPayload({
      totalStudents: 0,
      day: { date: "2026-11-29", count: 0, timeZone: "Asia/Dhaka" },
      month: { month: "2026-11", count: 0, timeZone: "Asia/Dhaka" },
    })
  );
  assert.ok(parsed, "a zero population is a valid response");
  assert.equal(parsed.totalStudents, 0);
  assert.equal(parsed.dayCount, 0);
  assert.equal(parsed.monthCount, 0);

  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-11");
  h.call().resolve({
    data: statsPayload({
      totalStudents: 0,
      day: { date: "2026-11-29", count: 0, timeZone: "Asia/Dhaka" },
      month: { month: "2026-11", count: 0, timeZone: "Asia/Dhaka" },
    }),
  });
  await pending;
  assert.equal(h.last().error, null, "a successful zero is not an error");
  assert.notEqual(h.last().stats, null);
});

test("missing required response fields are rejected", () => {
  const variants = [
    {},
    { day: statsPayload().day, month: statsPayload().month, generatedAt: "2026-11-29T10:00:00.000Z" },
    { totalStudents: 5, month: statsPayload().month, generatedAt: "2026-11-29T10:00:00.000Z" },
    { totalStudents: 5, day: statsPayload().day, generatedAt: "2026-11-29T10:00:00.000Z" },
    { totalStudents: 5, day: statsPayload().day, month: statsPayload().month },
    statsPayload({ day: { count: 1, timeZone: "Asia/Dhaka" } }),
    statsPayload({ day: { date: "2026-11-29", timeZone: "Asia/Dhaka" } }),
    statsPayload({ day: { date: "2026-11-29", count: 1 } }),
    statsPayload({ month: { count: 1, timeZone: "Asia/Dhaka" } }),
    statsPayload({ month: { month: "2026-11", timeZone: "Asia/Dhaka" } }),
    statsPayload({ month: { month: "2026-11", count: 1 } }),
  ];
  for (const payload of variants) {
    assert.equal(stats.parseAdminStats(payload), null, `rejected: ${JSON.stringify(payload)}`);
  }
});

test("non-numeric, negative and non-integer counts are rejected", () => {
  for (const totalStudents of [-1, 1.5, "42", null, true, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(stats.parseAdminStats(statsPayload({ totalStudents })), null, `totalStudents ${totalStudents}`);
  }
  for (const dayCount of [-3, 2.25, "7", null, Number.NaN]) {
    assert.equal(
      stats.parseAdminStats(statsPayload({ day: { date: "2026-11-29", count: dayCount, timeZone: "Asia/Dhaka" } })),
      null,
      `day.count ${dayCount}`
    );
  }
  for (const monthCount of [-10, 0.5, "310", undefined]) {
    assert.equal(
      stats.parseAdminStats(statsPayload({ month: { month: "2026-11", count: monthCount, timeZone: "Asia/Dhaka" } })),
      null,
      `month.count ${monthCount}`
    );
  }
});

test("impossible calendar keys in the response are rejected, real leap days accepted", () => {
  for (const date of ["2026-02-30", "2026-11-31", "2026-13-01", "2026-00-10", "2026-1-1", "29-11-2026", ""]) {
    assert.equal(
      stats.parseAdminStats(statsPayload({ day: { date, count: 1, timeZone: "Asia/Dhaka" } })),
      null,
      `day.date ${date}`
    );
  }
  assert.ok(
    stats.parseAdminStats(statsPayload({ day: { date: "2028-02-29", count: 1, timeZone: "Asia/Dhaka" } })),
    "2028-02-29 is a real leap day"
  );
  for (const month of ["2026-13", "2026-00", "2026-1", ""]) {
    assert.equal(
      stats.parseAdminStats(statsPayload({ month: { month, count: 1, timeZone: "Asia/Dhaka" } })),
      null,
      `month.month ${month}`
    );
  }
});

test("a response from a different time zone is rejected as malformed", () => {
  for (const timeZone of ["UTC", "Asia/Kolkata", "", null, 6]) {
    assert.equal(
      stats.parseAdminStats(statsPayload({ day: { date: "2026-11-29", count: 1, timeZone } })),
      null,
      `day.timeZone ${timeZone}`
    );
    assert.equal(
      stats.parseAdminStats(statsPayload({ month: { month: "2026-11", count: 1, timeZone } })),
      null,
      `month.timeZone ${timeZone}`
    );
  }
});

test("a response for a different selection than the one requested is rejected", () => {
  const payload = payloadFor("2026-11-30", "2026-12");
  assert.equal(stats.parseAdminStats(payload, { dateKey: "2026-11-29" }), null);
  assert.equal(stats.parseAdminStats(payload, { monthKey: "2026-11" }), null);
  assert.ok(stats.parseAdminStats(payload, { dateKey: "2026-11-30", monthKey: "2026-12" }));

  // An omitted selection means "server default", so any returned key is valid.
  assert.ok(stats.parseAdminStats(payload, { dateKey: null, monthKey: null }));
});

test("non-object payloads and unknown extra fields are handled", () => {
  for (const payload of [null, undefined, [], "ok", 42, true]) {
    assert.equal(stats.parseAdminStats(payload), null);
  }
  assert.equal(stats.parseAdminStats([statsPayload()]), null, "a non-empty array is not an object");
  assert.ok(stats.parseAdminStats(statsPayload(), undefined), "an omitted expectation accepts any valid keys");
  // Forward-compatible: an extra field does not break an otherwise valid body.
  assert.ok(stats.parseAdminStats({ ...statsPayload(), durationMs: 12 }));
});

test("a malformed response becomes a visible error, never a zero", async () => {
  for (const data of [
    {},
    statsPayload({ totalStudents: -1 }),
    statsPayload({ day: { date: "2026-02-30", count: 1, timeZone: "Asia/Dhaka" } }),
    null,
    "not json",
  ]) {
    const h = harness();
    const pending = h.controller.request("2026-11-29", "2026-11");
    h.call().resolve({ data });
    const result = await pending;
    assert.equal(result, null);
    assert.equal(h.last().error, stats.ADMIN_STATS_ERROR_MESSAGE);
    assert.equal(h.last().stats, null, "no statistics state is invented");
    assert.equal(h.last().loading, false);
  }
});

/* =========================
   Date and month behaviour
   ========================= */

test("a picked calendar day is sent as the same day in every browser time zone", () => {
  // The picker returns a Date holding the clicked calendar day in local time.
  // Reading local fields is zone-independent; converting through UTC is not.
  const dayKey = stats.calendarDayKeyFromLocalDate;
  assert.equal(dayKey(new Date(2026, 10, 29, 0, 0, 0, 0)), "2026-11-29");
  assert.equal(dayKey(new Date(2026, 10, 29, 23, 30, 0, 0)), "2026-11-29");
  assert.equal(dayKey(new Date(2026, 0, 1, 0, 0, 0, 0)), "2026-01-01");
  assert.equal(dayKey(new Date(2026, 11, 31, 23, 59, 59, 999)), "2026-12-31");
  assert.equal(dayKey(new Date(2028, 1, 29, 12, 0, 0, 0)), "2028-02-29");

  // The current process zone is reported so the recorded evidence is explicit.
  const offsetMinutes = new Date(2026, 10, 29, 0, 0, 0, 0).getTimezoneOffset();
  assert.equal(Number.isFinite(offsetMinutes), true);

  // Every derived key must equal the Date's own local calendar fields.
  for (let index = 0; index < 200; index += 1) {
    const date = new Date(2026, index % 12, (index % 28) + 1, index % 24, index % 60);
    const expected = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
      date.getDate()
    ).padStart(2, "0")}`;
    assert.equal(dayKey(date), expected);
  }
});

test("the calendar key is not derived from the UTC instant", () => {
  assert.equal(/toISOString\s*\(/.test(codeOnly(helper)), false, "helper must not slice a UTC timestamp");
  assert.equal(/toISOString\s*\(/.test(codeOnly(dashboard)), false, "page must not slice a UTC timestamp");
  assert.equal(/toISOString\s*\(/.test(stats.calendarDayKeyFromLocalDate.toString()), false);

  // A UTC instant whose local calendar day differs from the UTC calendar day.
  const shifted = new Date(Date.UTC(2026, 10, 28, 21, 0, 0));
  const localKey = stats.calendarDayKeyFromLocalDate(shifted);
  assert.equal(
    localKey,
    `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}-${String(
      shifted.getDate()
    ).padStart(2, "0")}`
  );
});

test("a picked calendar month is sent as the same month", () => {
  const monthKey = stats.calendarMonthKeyFromLocalDate;
  assert.equal(monthKey(new Date(2026, 10, 29, 0, 0, 0, 0)), "2026-11");
  assert.equal(monthKey(new Date(2026, 10, 1, 12, 0, 0, 0)), "2026-11");
  assert.equal(monthKey(new Date(2027, 0, 15, 23, 30, 0, 0)), "2027-01");
  for (let month = 0; month < 12; month += 1) {
    const date = new Date(2026, month, 15, 12, 0, 0, 0);
    assert.equal(monthKey(date), `2026-${String(month + 1).padStart(2, "0")}`);
  }
});

test("day and month selections convert to picker values without drifting", () => {
  for (const key of ["2026-01-01", "2026-11-29", "2026-12-31", "2028-02-29", "2027-03-01"]) {
    const date = stats.localDateFromCalendarDayKey(key);
    assert.ok(date instanceof Date, `picker value for ${key}`);
    assert.equal(stats.calendarDayKeyFromLocalDate(date), key);
    const [year, month, day] = key.split("-").map(Number);
    assert.equal(date.getFullYear(), year);
    assert.equal(date.getMonth(), month - 1);
    assert.equal(date.getDate(), day);
  }
  for (const key of ["2026-01", "2026-11", "2027-12"]) {
    const date = stats.localDateFromCalendarMonthKey(key);
    assert.ok(date instanceof Date, `picker value for ${key}`);
    assert.equal(stats.calendarMonthKeyFromLocalDate(date), key);
    assert.equal(date.getDate(), 1);
  }
  assert.equal(stats.localDateFromCalendarDayKey("2026-02-30"), null);
  assert.equal(stats.localDateFromCalendarMonthKey("2026-13"), null);
});

test("calendar key validation rejects impossible dates", () => {
  assert.equal(stats.isCalendarDayKey("2026-11-29"), true);
  assert.equal(stats.isCalendarDayKey("2028-02-29"), true);
  assert.equal(stats.isCalendarDayKey("2026-02-29"), false);
  assert.equal(stats.isCalendarDayKey("2100-02-29"), false);
  assert.equal(stats.isCalendarDayKey("2000-02-29"), true);
  assert.equal(stats.isCalendarDayKey("2026-04-31"), false);
  assert.equal(stats.isCalendarMonthKey("2026-11"), true);
  assert.equal(stats.isCalendarMonthKey("2026-13"), false);
  assert.equal(stats.isCalendarMonthKey("2026-11-01"), false);
});

test("the monthly card label is derived from the selected month key", () => {
  assert.equal(stats.monthLabelFromKey("2026-11"), "November 2026");
  assert.equal(stats.monthLabelFromKey("2027-01"), "January 2027");
  assert.equal(stats.monthLabelFromKey("2026-03"), "March 2026");
  assert.equal(stats.monthLabelFromKey(""), "");
  assert.equal(stats.monthLabelFromKey("2026-13"), "");
  // Label formatting cannot depend on the browser's locale or time zone: it is
  // computed from the key alone, with no Date object involved.
  assert.equal(/monthLabelFromKey[\s\S]{0,400}new Date\(/.test(helper), false);
});

test("changing the day never rewrites the month selection", async () => {
  const h = harness();
  const first = h.controller.request(null, null);
  h.call(0).resolve({ data: payloadFor("2026-11-29", "2026-11") });
  await first;

  const second = h.controller.request("2026-12-05", "2026-11");
  assert.equal(h.client.calls.length, 2);
  assert.deepEqual(h.call(1).config.params, { date: "2026-12-05", month: "2026-11" });
  h.call(1).resolve({ data: payloadFor("2026-12-05", "2026-11", { dayCount: 9, monthCount: 281 }) });
  await second;

  // The month figure and key are unchanged: only the day moved.
  assert.equal(h.last().stats.dayKey, "2026-12-05");
  assert.equal(h.last().stats.dayCount, 9);
  assert.equal(h.last().stats.monthKey, "2026-11");
  assert.equal(h.last().stats.monthCount, 281);
});

test("a month change keeps the selected day and returns that month's count", async () => {
  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-09");
  assert.deepEqual(h.call().config.params, { date: "2026-11-29", month: "2026-09" });
  h.call().resolve({ data: payloadFor("2026-11-29", "2026-09", { monthCount: 77 }) });
  await pending;
  assert.equal(h.last().stats.monthKey, "2026-09");
  assert.equal(h.last().stats.monthCount, 77);
  assert.equal(stats.monthLabelFromKey(h.last().stats.monthKey), "September 2026");
});

/* =========================
   Request lifecycle
   ========================= */

test("initial state is empty, then loading, then a successful result", async () => {
  const h = harness();
  assert.deepEqual(h.states, [], "no state is emitted before the first request");

  const pending = h.controller.request(null, null);
  assert.equal(h.last().loading, true);
  assert.equal(h.last().error, null);
  assert.equal(h.last().stats, null);

  h.call().resolve({ data: statsPayload() });
  const parsed = await pending;
  assert.ok(parsed);
  assert.equal(h.last().loading, false);
  assert.equal(h.last().error, null);
  assert.equal(h.last().stats.totalStudents, 50000);
});

test("a failed request surfaces an error and no statistics", async () => {
  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-11");
  h.call().reject(new Error("Network Error"));
  const result = await pending;
  assert.equal(result, null);
  assert.equal(h.last().loading, false);
  assert.equal(h.last().error, stats.ADMIN_STATS_ERROR_MESSAGE);
  assert.equal(h.last().stats, null);
  assert.equal(/Network Error/.test(JSON.stringify(h.last())), false, "transport detail is not surfaced");
});

test("a server error body is not exposed to the user", async () => {
  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-11");
  const error = new Error("Request failed with status code 500");
  error.response = { status: 500, data: { message: "internal", stack: "secret", token: "abc" } };
  h.call().reject(error);
  await pending;
  assert.equal(h.last().error, stats.ADMIN_STATS_ERROR_MESSAGE);
  assert.equal(/secret|abc|500/.test(h.last().error), false);
});

test("retry re-issues the same selection and clears the error", async () => {
  const h = harness();
  const first = h.controller.request("2026-11-29", "2026-11");
  h.call(0).reject(new Error("boom"));
  await first;
  assert.equal(h.last().error, stats.ADMIN_STATS_ERROR_MESSAGE);

  const second = h.controller.retry();
  assert.equal(h.client.calls.length, 2);
  assert.deepEqual(h.call(1).config.params, { date: "2026-11-29", month: "2026-11" });
  assert.equal(h.last().loading, true);
  assert.equal(h.last().error, null, "the stale error is cleared while retrying");
  h.call(1).resolve({ data: payloadFor("2026-11-29", "2026-11", { totalStudents: 10020 }) });
  await second;
  assert.equal(h.last().error, null);
  assert.equal(h.last().stats.totalStudents, 10020);
});

test("retry before any completed request repeats the initial defaults", async () => {
  const h = harness();
  const first = h.controller.request(null, null);
  h.call(0).reject(new Error("offline"));
  await first;
  const second = h.controller.retry();
  assert.deepEqual(h.call(1).config.params, {}, "still no forced client-side date");
  h.call(1).resolve({ data: payloadFor("2026-11-30", "2026-11") });
  await second;
  assert.equal(h.last().stats.dayKey, "2026-11-30");
});

test("a new request aborts the one in flight", async () => {
  const h = harness();
  const first = h.controller.request("2026-11-29", "2026-11");
  const firstCall = h.call(0);
  assert.equal(firstCall.config.signal.aborted, false);

  const second = h.controller.request("2026-11-30", "2026-11");
  assert.equal(firstCall.config.signal.aborted, true, "the superseded request is cancelled");
  assert.equal(h.call(1).config.signal.aborted, false);

  firstCall.resolve({ data: payloadFor("2026-11-29", "2026-11", { dayCount: 1 }) });
  h.call(1).resolve({ data: payloadFor("2026-11-30", "2026-11", { dayCount: 2 }) });
  await Promise.all([first, second]);

  assert.equal(h.last().stats.dayKey, "2026-11-30");
  assert.equal(h.last().stats.dayCount, 2, "the older response never overwrites the newer one");
});

test("a slow earlier response cannot overwrite a newer selection", async () => {
  const h = harness();
  const first = h.controller.request("2026-11-29", "2026-11");
  const second = h.controller.request("2026-12-01", "2026-11");

  // The newer response lands first, then the older one arrives late.
  h.call(1).resolve({ data: payloadFor("2026-12-01", "2026-11", { dayCount: 50 }) });
  await second;
  const afterNewer = h.last();
  h.call(0).resolve({ data: payloadFor("2026-11-29", "2026-11", { dayCount: 3 }) });
  await first;

  assert.equal(h.last().stats.dayKey, "2026-12-01");
  assert.equal(h.last().stats.dayCount, 50);
  assert.equal(h.last().loading, false);
  assert.equal(h.last().error, null);
  assert.deepEqual(h.last(), afterNewer, "the late response changed nothing");
});

test("an older request's completion does not clear a newer request's loading state", async () => {
  const h = harness();
  const first = h.controller.request("2026-11-29", "2026-11");
  const second = h.controller.request("2026-12-01", "2026-11");

  h.call(0).resolve({ data: payloadFor("2026-11-29", "2026-11") });
  await first;
  assert.equal(h.last().loading, true, "still loading the newer selection");

  h.call(1).resolve({ data: payloadFor("2026-12-01", "2026-11") });
  await second;
  assert.equal(h.last().loading, false);
});

test("an older request's failure does not raise an error over newer data", async () => {
  const h = harness();
  const first = h.controller.request("2026-11-29", "2026-11");
  const second = h.controller.request("2026-12-01", "2026-11");

  h.call(1).resolve({ data: payloadFor("2026-12-01", "2026-11") });
  await second;
  const afterNewer = h.last();

  h.call(0).reject(new Error("late failure"));
  await first;
  assert.equal(h.last().error, null, "a superseded failure is ignored");
  assert.deepEqual(h.last(), afterNewer);
});

test("rapid day and month changes end on the final selection only", async () => {
  const h = harness();
  const a = h.controller.request("2026-11-01", "2026-11");
  const b = h.controller.request("2026-11-15", "2026-11");
  const c = h.controller.request("2026-11-15", "2026-12");

  assert.equal(h.client.calls.length, 3);
  assert.equal(h.call(0).config.signal.aborted, true);
  assert.equal(h.call(1).config.signal.aborted, true);
  assert.equal(h.call(2).config.signal.aborted, false);
  assert.deepEqual(h.call(2).config.params, { date: "2026-11-15", month: "2026-12" });

  h.call(2).resolve({ data: payloadFor("2026-11-15", "2026-12", { dayCount: 4, monthCount: 60 }) });
  await c;
  h.call(1).resolve({ data: payloadFor("2026-11-15", "2026-11") });
  await b;
  h.call(0).resolve({ data: payloadFor("2026-11-01", "2026-11") });
  await a;

  assert.equal(h.last().stats.dayKey, "2026-11-15");
  assert.equal(h.last().stats.dayCount, 4);
  assert.equal(h.last().stats.monthKey, "2026-12");
  assert.equal(h.last().stats.monthCount, 60);
});

test("cancel aborts the request and silences a late resolution or rejection", async () => {
  const h = harness();
  const pending = h.controller.request("2026-11-29", "2026-11");
  const call = h.call(0);
  const emitted = h.states.length;

  h.controller.cancel();
  assert.equal(call.config.signal.aborted, true);

  call.reject(Object.assign(new Error("canceled"), { name: "CanceledError" }));
  await pending;
  assert.equal(h.states.length, emitted, "nothing is emitted after cancel");
  assert.equal(h.last().loading, true, "state frozen at the moment of cancellation");

  const h2 = harness();
  const pending2 = h2.controller.request("2026-11-29", "2026-11");
  h2.controller.cancel();
  h2.call(0).resolve({ data: statsPayload() });
  await pending2;
  assert.equal(h2.last().stats, null, "a response arriving after cancel is ignored");
});

test("a request can still be issued after a cancel (Strict Mode remount)", async () => {
  const h = harness();
  const first = h.controller.request(null, null);
  h.controller.cancel();
  h.call(0).resolve({ data: statsPayload() });
  await first;
  assert.equal(h.last().stats, null);

  const second = h.controller.request(null, null);
  assert.equal(h.client.calls.length, 2, "the remounted effect fetches again");
  h.call(1).resolve({ data: statsPayload() });
  await second;
  assert.equal(h.last().stats.totalStudents, 50000);
  assert.equal(h.last().loading, false);
});

test("request dependencies are stable: one request produces exactly one call", async () => {
  const h = harness();
  const pending = h.controller.request(null, null);
  h.call().resolve({ data: statsPayload() });
  await pending;
  assert.equal(h.client.calls.length, 1);
  assert.equal(h.states.length, 2, "loading, then the result; no loop");
});

/* =========================
   Dashboard wiring (source assertions)
   ========================= */

test("the dashboard uses the shared HTTP client and the statistics helper", () => {
  assert.match(dashboard, /import http from "@\/lib\/http";/);
  assert.match(dashboard, /\bcreateAdminStatsController\(\{ client: http, onChange: setStatsState \}\)/);
  assert.match(dashboard, /from "@\/lib\/adminStats";/);
  // P1-F (superseded expectation): the page no longer issues any HTTP call of
  // its own. The legacy bulk list is gone and both endpoints are owned by their
  // helper modules, so `API_BASE` is no longer imported here.
  assert.equal(/import \{ API_BASE \}/.test(dashboard), false);
  assert.equal(/http\.(get|post|put|delete)\(/.test(dashboard), false);
  // The endpoint and origin live in one place, so a second copy cannot drift.
  assert.equal(dashboard.includes("/api/v1/admin/students/stats"), false);
  assert.equal(dashboard.includes("ADMIN_STATS_URL"), false);
  // No new authentication path and no production URL fallback.
  assert.equal(/localStorage|sessionStorage/.test(dashboard), false);
  assert.equal(/https?:\/\/(?!127\.0\.0\.1|localhost)/.test(dashboard), false);
  assert.equal(/axios\.create/.test(dashboard), false);
});

test("the statistics endpoint is built only by the helper", () => {
  assert.match(helper, /export const ADMIN_STATS_PATH = "\/api\/v1\/admin\/students\/stats";/);
  assert.match(helper, /export const ADMIN_STATS_URL = `\$\{API_BASE\}\$\{ADMIN_STATS_PATH\}`;/);
  assert.match(helper, /import \{ API_BASE \} from "@\/lib\/config";/);
});

test("the dashboard no longer aggregates statistics on the client", () => {
  for (const forbidden of [
    "buildBuckets",
    "getCreatedDate",
    "objectIdToDate",
    "monthMap",
    "dayMap",
    "setTotalUsers",
    "setDailyRequests",
    "setMonthlyRequests",
    "unique.length",
    "allUsers.length",
    "localDayKey",
    "localMonthKey",
  ]) {
    assert.equal(dashboard.includes(forbidden), false, `removed: ${forbidden}`);
  }
});

test("the three KPI cards read their counts from the statistics response", () => {
  assert.match(dashboard, /completedCount=\{dayValue\} totalCount=\{dayValue \|\| 1\}/);
  assert.match(dashboard, /completedCount=\{monthValue\} totalCount=\{monthValue \|\| 1\}/);
  assert.match(dashboard, /completedCount=\{totalValue\}/);
  assert.match(dashboard, /const totalValue = stats \? stats\.totalStudents : null;/);
  // P1-F (superseded expectation): the value expressions are now named matches
  // so a card can also reason about staleness, but the mapping is unchanged.
  assert.match(dashboard, /const dayValue = selectedDate === null \? 0 : dayMatches \? \(stats as AdminStats\)\.dayCount : null;/);
  assert.match(dashboard, /const monthValue = monthMatches \? \(stats as AdminStats\)\.monthCount : null;/);
  assert.match(dashboard, /stats\.dayKey === dayKey/);
  assert.match(dashboard, /stats\.monthKey === selectedMonthKey/);
});

test("the existing KPI labels are unchanged", () => {
  assert.match(dashboard, /Booking Requests by Date/);
  assert.match(dashboard, /Total Users/);
  assert.match(dashboard, /\{monthLabel \? `\$\{monthLabel\} Booking Requests` : "Monthly Booking Requests"\}/);
  assert.equal(/Total Students|Students by Date|Registrations by Date/.test(dashboard), false);
});

test("the monthly label follows the selected month, not the selected day", () => {
  assert.match(dashboard, /const monthLabel = monthLabelFromKey\(selectedMonthKey \|\| \(stats \? stats\.monthKey : ""\)\);/);
  // The old coupling used selectedDate for the label.
  assert.equal(/currentMonthName/.test(dashboard), false);
  assert.equal(/toLocaleString\(\s*"default"/.test(dashboard), false);
  assert.match(dashboard, /selected=\{selectedDate\}/);
  assert.match(dashboard, /selected=\{selectedMonthKey \? localDateFromCalendarMonthKey\(selectedMonthKey\) : null\}/);
});

test("day and month selections are independent state", () => {
  assert.match(dashboard, /const \[selectedDate, setSelectedDate\] = useState<Date \| null>\(null\);/);
  assert.match(dashboard, /const \[selectedMonthKey, setSelectedMonthKey\] = useState<string>\(""\);/);
  // The month handler must not write the day selection.
  const monthHandler = between(dashboard, "const handleMonthChange", "const handleRetryStats");
  assert.equal(/setSelectedDate/.test(monthHandler), false, "month change must not move the day picker");
  assert.match(monthHandler, /setSelectedMonthKey\(monthKey\)/);
});

test("a cleared day sends no request and displays zero", () => {
  const dateHandler = between(dashboard, "const handleDateChange", "const handleMonthChange");
  assert.match(dateHandler, /if \(!date\) return;/);
  // P1-F (superseded expectation): the same rule, expressed through the named
  // `dayMatches` guard so a retained figure can be labelled stale.
  assert.match(dashboard, /const dayValue = selectedDate === null \? 0 : dayMatches \? \(stats as AdminStats\)\.dayCount : null;/);
  assert.equal(/date:\s*""/.test(dashboard), false, "an empty date parameter is never sent");
  assert.equal(/date:\s*""/.test(helper), false);
});

test("a month request with no day omits the date parameter", () => {
  const monthHandler = between(dashboard, "const handleMonthChange", "const handleRetryStats");
  assert.match(monthHandler, /const dayKey = selectedDate \? calendarDayKeyFromLocalDate\(selectedDate\) : null;/);
  assert.match(monthHandler, /statsController\.request\(dayKey, monthKey\)/);
  assert.match(dashboard, /selectedDate === null \? 0/);
});

test("loading, error and retry states are explicit", () => {
  assert.match(dashboard, /Loading statistics…/);
  assert.match(dashboard, /ADMIN_STATS_ERROR_MESSAGE/);
  assert.match(dashboard, /onClick=\{handleRetryStats\}/);
  assert.match(dashboard, /aria-live="polite"/);
  // A failure is distinguishable from a zero: the error text is rendered.
  assert.match(dashboard, /statsState\.error \? \(/);
  assert.equal(/catch\s*\([^)]*\)\s*\{[^}]*setSelectedDate/.test(dashboard), false);
});

test("statistics requests are not triggered by the table", () => {
  // P1-F (superseded expectation): the legacy table effect no longer exists, so
  // the scope is now the list-request block itself.
  const listEffect = between(
    dashboard,
    "/* -------- List request:",
    "/* -------- Statistics handlers"
  );
  assert.equal(/statsController/.test(listEffect), false, "the list effect never requests statistics");
  assert.equal(/setStatsState/.test(listEffect), false);
  assert.equal(/setSelectedDate|setSelectedMonthKey/.test(listEffect), false);
  assert.match(listEffect, /listController\.request\(query\)/);

  // Exactly four statistics request sites: initial, day, month, retry. The
  // single setTimeout in the page is the approved search debounce, not polling.
  const requestCalls = dashboard.match(/statsController\.request\(/g) || [];
  assert.equal(requestCalls.length, 4);
  assert.equal(/setInterval/.test(dashboard), false, "no polling");
});

test("the KPI values are independent of the student list", () => {
  // P1-F (superseded expectation - this replaced "the legacy table request is
  // retained unchanged for P1-F"): the bulk request is gone, and no KPI figure
  // may be derived from the list state or its rows.
  assert.equal(/api\/v1\/admin\/users/.test(dashboard), false);
  assert.equal(/limit:\s*\d+/.test(dashboard), false);
  assert.equal(/allUsers|setAllUsers/.test(dashboard), false);
  assert.equal(/rows\.length/.test(dashboard), false, "no KPI is computed from returned rows");
  assert.match(dashboard, /const totalValue = stats \? stats\.totalStudents : null;/);
  assert.equal(/totalValue\s*=.*listState/.test(dashboard), false, "the KPI total never reads list state");
  assert.match(dashboard, /<TableAdmin/);
});

test("the statistics module is imported only by the Admin dashboard", () => {
  const importers = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;
      const text = read(path.relative(root, full));
      if (text.includes("@/lib/adminStats")) importers.push(path.relative(root, full).replace(/\\/g, "/"));
    }
  };
  walk(path.join(root, "src"));
  assert.deepEqual(importers, [DASHBOARD]);
});

test("BDM and Teacher dashboards are untouched by this change", () => {
  for (const relativePath of [
    "src/app/(withBDM)/bdm/dashboard/page.tsx",
    "src/app/(withTEACHER)/teacher/dashboard/page.tsx",
    "src/components/tableAdmin.tsx",
  ]) {
    const text = source(relativePath);
    assert.equal(text.includes("admin/students/stats"), false, `${relativePath} does not call the Admin endpoint`);
    assert.equal(text.includes("adminStats"), false, `${relativePath} does not import the Admin helper`);
  }
});
