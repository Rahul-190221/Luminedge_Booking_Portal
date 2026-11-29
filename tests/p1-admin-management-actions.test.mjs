// P1-G - Admin management actions: identity-safe details, single submission,
// bounded repeated page correction and modal/row synchronisation.
//
// Class split, stated explicitly because the two kinds of evidence are not the
// same thing:
//   * the list-controller guarantees are EXECUTED against the real TypeScript
//     module through the repository's source loader (no browser, no React);
//   * the component guarantees are SOURCE-LEVEL assertions, because TableAdmin
//     is a JSX component and this suite deliberately does not add a React
//     renderer. Their behavioural proof is the real-browser run against the real
//     backend recorded in context/testing.md section 9.4.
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

const source = (relativePath) =>
  fs.readFileSync(path.join(root, relativePath), "utf8").replace(/\r\n/g, "\n");

const students = await import(pathToFileURL(path.join(root, HELPER)).href);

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
  return text.slice(start, end + "\n  };".length);
};

/* =========================
   Harness (list controller)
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
  status: "active",
  isDeleted: false,
  createdAt: "2026-11-01T00:00:00.000Z",
  ...overrides,
});

const listPayload = (query, overrides = {}) => {
  const total = overrides.total ?? 1;
  const totalPages = overrides.totalPages ?? Math.max(1, Math.ceil(total / query.pageSize));
  return {
    users: overrides.users ?? [row("a")],
    page: overrides.page ?? query.page,
    pageSize: overrides.pageSize ?? query.pageSize,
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

/** Settle the controller chain until the next request exists (no fixed tick count). */
const untilCall = async (h, index, limit = 64) => {
  for (let i = 0; i < limit && h.client.calls.length <= index; i += 1) await Promise.resolve();
  assert.ok(h.client.calls.length > index, "call " + index + " was issued");
};

/* =========================
   Executed: correction bounds
   ========================= */

test("the correction budget and the fallback notice are explicit constants", () => {
  assert.equal(students.MAX_PAGE_CORRECTIONS, 2);
  assert.match(students.PAGE_OUT_OF_RANGE_NOTICE, /no longer available/i);
  assert.match(students.PAGE_OUT_OF_RANGE_NOTICE, /first page/i);
});

test("a fresh list state carries no notice, so nothing is explained away", () => {
  assert.equal(students.initialStudentListState().notice, null);
  assert.equal(students.initialStudentListState(true).notice, null);
  assert.equal(students.initialStudentListState(true).loading, true);
});

test("an ordinary successful page carries no notice", async () => {
  const h = harness();
  const query = q();
  const pending = h.controller.request(query);
  h.call().resolve({ data: listPayload(query) });
  await pending;
  assert.equal(h.last().notice, null);
  assert.equal(h.last().error, null);
});

test("a failure clears any previous notice", async () => {
  const h = harness();
  const query = q({ page: 9 });
  const pending = h.controller.request(query);
  h.call(0).resolve({ data: listPayload(query, { users: [], total: 41, totalPages: 3 }) });
  await untilCall(h, 1);
  h.call(1).resolve({ data: listPayload({ ...query, page: 3 }, { users: [], total: 21, totalPages: 2 }) });
  await untilCall(h, 2);
  h.call(2).reject(new Error("read failed"));
  await pending;
  assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);
  assert.equal(h.last().notice, null);
});

test("the second correction always targets page 1, so the loop cannot repeat", async () => {
  const h = harness();
  const query = q({ page: 7, pageSize: 10 });
  const pending = h.controller.request(query);

  h.call(0).resolve({ data: listPayload(query, { users: [], total: 41, totalPages: 4 }) });
  await untilCall(h, 1);
  assert.equal(h.call(1).config.params.page, "4");

  h.call(1).resolve({ data: listPayload({ ...query, page: 4 }, { users: [], total: 21, totalPages: 2 }) });
  await untilCall(h, 2);
  assert.equal(h.call(2).config.params.page, "1", "page 1, not the new totalPages");

  h.call(2).resolve({ data: listPayload({ ...query, page: 1 }, { users: [row("a")], total: 21, totalPages: 2 }) });
  const result = await pending;
  assert.equal(result.page, 1);
  assert.equal(h.client.calls.length, 3, "exactly three requests for this query");
  assert.equal(h.last().notice, students.PAGE_OUT_OF_RANGE_NOTICE);
});

test("an empty population still never needs a correction", async () => {
  const h = harness();
  const query = q({ page: 1, search: "nobody" });
  const pending = h.controller.request(query);
  h.call().resolve({
    data: listPayload(query, { users: [], total: 0, totalPages: 1, hasMore: false }),
  });
  const result = await pending;
  assert.equal(h.client.calls.length, 1);
  assert.equal(result.page, 1);
  assert.equal(h.last().notice, null);
});

/* =========================
   Executed: one transition, one read
   ========================= */

test("one query transition issues exactly one read", async () => {
  const h = harness();
  const query = q({ search: "ayesha", pageSize: 10 });
  const pending = h.controller.request(query);
  assert.equal(h.client.calls.length, 1, "one read for one effective query");

  h.call(0).resolve({ data: listPayload(query, { users: [row("a")], total: 1 }) });
  await pending;
  assert.equal(h.client.calls.length, 1, "and it is not re-issued by the same transition");
  assert.equal(h.last().error, null);
});

test("a genuinely new query aborts the previous read and still publishes", async () => {
  const h = harness();
  const first = h.controller.request(q({ pageSize: 10 }));
  const second = h.controller.request(q({ pageSize: 10, search: "bilal" }));
  assert.equal(h.client.calls.length, 2, "a genuinely new query is fetched");
  assert.equal(h.call(0).config.signal.aborted, true, "and the previous one is aborted");

  h.call(1).resolve({ data: listPayload(q({ pageSize: 10, search: "bilal" })) });
  await second;
  // The superseded request settles too, but publishes nothing.
  h.call(0).resolve({ data: listPayload(q({ pageSize: 10 })) });
  await first;
  assert.equal(h.last().result.filters.search, "bilal");
});

test("a mutation refresh re-reads the current query while a read is in flight", async () => {
  const h = harness();
  const query = q({ pageSize: 10 });
  const first = h.controller.request(query);
  const refreshed = h.controller.refresh();
  assert.equal(h.client.calls.length, 2, "the explicit refresh is a real read");

  h.call(1).resolve({ data: listPayload(query, { users: [row("fresh")] }) });
  await refreshed;
  h.call(0).resolve({ data: listPayload(query, { users: [row("stale")] }) });
  await first;
  assert.equal(h.last().result.users[0]._id, "fresh", "the refresh result survives the older response");
});

test("after a cancel the same query can be fetched again (remount)", async () => {
  const h = harness();
  const query = q({ pageSize: 10 });
  const first = h.controller.request(query);
  h.controller.cancel();
  h.call(0).reject(Object.assign(new Error("canceled"), { name: "CanceledError" }));
  await first;

  const retried = h.controller.request({ ...query });
  assert.equal(h.client.calls.length, 2, "a cancelled query is not poisoned");
  h.call(1).resolve({ data: listPayload(query) });
  await retried;
  assert.equal(h.last().error, null);
});

test("a retry after a failure re-reads the same query and never replays a mutation", async () => {
  const h = harness();
  const query = q({ pageSize: 10 });
  const first = h.controller.request(query);
  h.call(0).reject(new Error("boom"));
  await first;
  assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);

  const retried = h.controller.retry();
  assert.equal(h.client.calls.length, 2);
  assert.deepEqual(h.call(1).config.params, h.call(0).config.params, "the same read");
  h.call(1).resolve({ data: listPayload(query) });
  await retried;
  assert.equal(h.last().error, null);
});

/* =========================
   Source-level: details identity (executed in the browser)
   ========================= */

test("a details response may only publish for the selection that owns the modal", () => {
  const body = codeOnly(functionBody(table, "fetchUserMockData"));
  assert.match(body, /ticket:\s*number/, "the request carries its identity ticket");
  assert.match(
    body,
    /if\s*\(\s*ticket\s*!==\s*detailsTicket\.current\s*\)\s*return/,
    "a stale ticket publishes nothing"
  );
  const successGate = body.slice(body.indexOf("response.status === 200"));
  assert.ok(
    body.indexOf("ticket !== detailsTicket.current") < body.indexOf("setSubmittedItems"),
    "the guard runs before any state is published"
  );
  assert.ok(successGate.includes("setSubmittedItems"), "the success path still publishes");
  const catchBlock = body.slice(body.indexOf("} catch (error) {"));
  assert.match(catchBlock, /ticket !== detailsTicket\.current/, "a stale failure is silent too");
});

test("opening details clears the previous student's history and takes a new ticket", () => {
  const body = codeOnly(functionBody(table, "onViewDetails"));
  assert.match(body, /detailsTicket\.current \+= 1/, "a new ticket is taken");
  assert.match(body, /setSubmittedItems\(\[\]\)/, "the previous history is cleared");
  assert.match(body, /setLastMock\(null\)/, "the previous latest mock is cleared");
  assert.match(body, /fetchUserMockData\(user\._id, detailsTicket\.current\)/, "the ticket is passed");
  assert.ok(
    body.indexOf("setSubmittedItems([])") < body.indexOf("fetchUserMockData"),
    "clearing happens before the request is issued"
  );
});

test("closing the modal invalidates an in-flight details request", () => {
  const body = codeOnly(functionBody(table, "closeModal"));
  assert.match(body, /detailsTicket\.current \+= 1/, "the ticket is invalidated");
  assert.match(body, /setSelectedUser\(null\)/);
  assert.match(body, /setIsModalOpen\(false\)/);
  assert.match(body, /setSubmittedItems\(\[\]\)/);
  assert.match(body, /setLastMock\(null\)/);
});

/* =========================
   Source-level: one action, one write
   ========================= */

test("block/unblock and status changes are guarded per row and released afterwards", () => {
  const block = codeOnly(functionBody(table, "onToggleBlockUser"));
  assert.match(block, /if \(!startRowMutation\(userId\)\) return;/, "the row guard is taken first");
  assert.match(block, /finally \{\s*endRowMutation\(userId\);/, "and always released");

  const status = codeOnly(functionBody(table, "onChangeStatus"));
  assert.match(status, /if \(!startRowMutation\(_id\)\) return;/, "the row guard is taken first");
  assert.match(status, /finally \{\s*endRowMutation\(_id\);/, "and always released");
});

test("the row guard is synchronous, so two clicks in one tick cannot both pass", () => {
  const body = codeOnly(functionBody(table, "startRowMutation"));
  assert.match(body, /pendingRowsRef\.current\.has\(id\)/, "a ref, not render state, decides");
  assert.match(body, /pendingRowsRef\.current\.add\(id\)/);
  assert.match(body, /setPendingRowIds/, "the render state follows the ref");
});

test("the multi-write save is guarded by a synchronous ref and always released", () => {
  const body = codeOnly(functionBody(table, "saveAllData"));
  assert.match(body, /if \(savingRef\.current\) return;/, "the guard is taken first");
  assert.match(body, /savingRef\.current = true/);
  assert.match(body, /savingRef\.current = false/, "the guard is always released");
  assert.ok(
    body.indexOf("savingRef.current = true") < body.indexOf("update-multiple"),
    "the guard is taken before the first write"
  );
});

test("the pending controls are disabled so a second click is not even offered", () => {
  const code = codeOnly(table);
  assert.match(
    code,
    /disabled=\{pendingRowIds\.includes\(user\._id\)\}/,
    "the row status control is disabled while its write is pending"
  );
  assert.match(code, /disabled=\{saving\}/, "the Save control is disabled while saving");
  assert.match(code, /saving \? "Saving…" : /, "and says so");
});

test("a partial success still reports the failed write and refreshes after the settled batch", () => {
  const body = codeOnly(functionBody(table, "saveAllData"));
  // The add and the edit remain separate writes; the refresh is still once.
  assert.match(body, /update-multiple/);
  assert.match(body, /update-one/);
  assert.match(body, /mutated = true/, "a successful write marks the batch");
  assert.match(body, /if \(mutated\) onMutationSuccess\(\);/, "one refresh after everything settled");
  assert.match(body, /toast\.error\("Failed to save new entries\."\)/);
  assert.match(body, /toast\.error\(\s*`Error updating mock:/, "a failed edit is reported as a failure");
});

/* =========================
   Source-level: modal follows the refreshed row
   ========================= */

test("the open modal adopts the refreshed row so Purchased and Remaining are current", () => {
  const code = codeOnly(table);
  const effectStart = code.indexOf("const fresh = rows.find(");
  assert.ok(effectStart > 0, "the re-sync effect exists");
  const effect = code.slice(effectStart - 200, effectStart + 200);
  assert.match(effect, /candidate\._id === selectedUser\._id/, "matched by identity");
  assert.match(effect, /setSelectedUser\(fresh\)/, "the freshest server row wins");
  assert.match(code, /\}, \[rows, selectedUser\]\);/, "and it reacts to refreshed rows");
});

/* =========================
   Source-level: the correction notice is surfaced
   ========================= */

test("the capped correction is visible instead of being presented as an ordinary page", () => {
  assert.match(codeOnly(table), /\{notice && !loading && !error && \(/, "rendered only for a real page");
  assert.match(codeOnly(table), /role="status"/, "announced, not just coloured");
  assert.match(codeOnly(dashboard), /notice=\{listState\.notice\}/, "the dashboard passes it through");
  const listState = helper.slice(helper.indexOf("export type StudentListState"));
  assert.match(listState.slice(0, 600), /notice: string \| null/);
});

test("no management endpoint, payload or new request shape was introduced", () => {
  const code = codeOnly(table);
  const endpoints = [
    "/api/v1/user/${userId}",
    "/api/v1/user/block/${userId}",
    "/api/v1/user/status/${_id}",
    "/api/v1/user/update-multiple/${selectedUser._id}",
    "/api/v1/user/update-one/${selectedUser._id}",
  ];
  for (const endpoint of endpoints) {
    assert.ok(code.includes(endpoint), `unchanged endpoint: ${endpoint}`);
  }
  assert.equal(/http\.(patch|delete)\(/.test(code), false, "no new verb is used");
  assert.equal(
    (code.match(/http\.(get|put)\(/g) || []).length,
    endpoints.length,
    "exactly the same five call sites as before"
  );
});
