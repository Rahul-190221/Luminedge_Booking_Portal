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
  // P1-H-C1: the release moved into a `finally`, so a completed save whose
  // modal closed still frees the guard for whichever modal is open next.
  const release = body.slice(body.indexOf("} finally {"));
  assert.match(release, /savingRef\.current = false/, "released in the finally block");
  assert.match(release, /setSaving\(false\)/, "the visible saving state is cleared too");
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
  assert.match(body, /if \(mutated\) refreshAfterMutation\(\);/, "one refresh after everything settled");
  assert.match(body, /toast\.error\("Failed to save new entries\."\)/);
  assert.match(body, /toast\.error\(\s*`Error updating mock:/, "a failed edit is reported as a failure");
  const refresh = codeOnly(functionBody(table, "refreshAfterMutation"));
  assert.match(refresh, /onMutationSuccess\(\);/, "the marker still asks the dashboard to refresh");
});

/* =========================
   Source-level: modal follows the refreshed row
   ========================= */

test("the open modal adopts the refreshed row so Purchased and Remaining are current", () => {
  const code = codeOnly(table);
  const effectStart = code.indexOf("const fresh = rows.find(");
  assert.ok(effectStart > 0, "the re-sync effect exists");
  const effect = code.slice(effectStart - 300, effectStart + 900);
  assert.match(effect, /candidate\._id === selectedUser\._id/, "matched by identity");
  assert.match(effect, /setSelectedUser\(fresh\)/, "the freshest server row wins");
  assert.match(
    code,
    /\}, \[rows, loading, error, selectedUser\]\);/,
    "and it reacts to refreshed rows, the load state and failure state (P1-H-C1)"
  );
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

/* =========================
   P1-H-C1: LUM-I64 - a save publishes only into its own modal
   ========================= */

test("a save captures the initiating student and the modal generation before the first write", () => {
  const body = codeOnly(functionBody(table, "saveAllData"));
  assert.match(body, /const targetUserId = selectedUser\._id;/, "the student is captured");
  assert.match(body, /const saveTicket = detailsTicket\.current;/, "the modal generation is captured");
  assert.match(
    body,
    /const isOriginatingModal = \(\) => detailsTicket\.current === saveTicket;/,
    "publication is gated on the same generation"
  );
  assert.ok(
    body.indexOf("const targetUserId") < body.indexOf("update-multiple"),
    "the student is captured before the first await"
  );
  assert.ok(
    body.indexOf("const saveTicket") < body.indexOf("update-multiple"),
    "the generation is captured before the first await"
  );
  assert.ok(
    body.includes("update-multiple/${targetUserId}") && body.includes("update-one/${targetUserId}"),
    "both writes keep the captured student, not whoever is selected when they resolve"
  );
});

test("every modal publication in the save path is gated by the originating modal", () => {
  const body = codeOnly(functionBody(table, "saveAllData"));
  assert.equal(
    body.split("if (isOriginatingModal())").length - 1,
    2,
    "one gate per publication block: the added rows/draft, then the edited rows"
  );
  assert.match(
    body,
    /if \(isOriginatingModal\(\)\) \{\s*setSubmittedItems\(\(prev\) => \[/,
    "the new history rows are gated"
  );
  assert.match(
    body,
    /if \(isOriginatingModal\(\)\) \{\s*setSubmittedItems\(\(prev\) => \[[\s\S]{0,600}?setItems\(\[/,
    "the draft reset is inside the same gate, so another student's draft survives"
  );
  assert.match(
    body,
    /if \(isOriginatingModal\(\)\) \{\s*setSubmittedItems\(\(prev\) =>\s*prev\.map\(/,
    "the edited history row is gated"
  );
  assert.equal(
    (body.match(/setSubmittedItems\(/g) || []).length,
    2,
    "no unguarded history publication remains"
  );
  assert.equal(
    (body.match(/setItems\(\[/g) || []).length,
    1,
    "no unguarded draft reset remains"
  );
  assert.equal(
    /setSelectedUser|setLastMock|setIsModalOpen/.test(body),
    false,
    "the save never republishes the modal's selection or latest mock"
  );
});

test("closing a modal never cancels or replays the submitted write", () => {
  const body = codeOnly(functionBody(table, "saveAllData"));
  assert.equal(
    (body.match(/if \(savingRef\.current\) return;/g) || []).length,
    1,
    "exactly one save at a time, independent of the modal"
  );
  assert.equal(
    /detailsTicket\.current === saveTicket\) return/.test(body),
    false,
    "a changed generation suppresses publication only, never the write"
  );
  assert.match(body, /\} finally \{/, "release is unconditional");
});

test("truthful completion feedback is not attributed to the open student", () => {
  const body = codeOnly(functionBody(table, "saveAllData"));
  const toasts = body.match(/toast\.(success|error)\([^;\n]*/g) || [];
  assert.ok(toasts.length >= 3, "the outcomes are still reported");
  for (const entry of toasts) {
    assert.equal(/selectedUser|targetUserId|\$\{.*name/.test(entry), false, `toast names a student: ${entry}`);
  }
  assert.match(body, /toast\.success\("New mock entries saved\."\)/, "the action is still reported");
});

test("reopening the same student creates a distinct modal generation", () => {
  const open = codeOnly(functionBody(table, "onViewDetails"));
  const close = codeOnly(functionBody(table, "closeModal"));
  assert.match(open, /detailsTicket\.current \+= 1/, "opening takes a generation");
  assert.match(close, /detailsTicket\.current \+= 1/, "closing retires it");
  assert.match(open, /setModalNotice\(null\)/, "an old absence notice is retired on open");
  assert.match(close, /setModalNotice\(null\)/, "and on an explicit close");
});

/* =========================
   P1-H-C1: LUM-I65 - a modal whose student left the result
   ========================= */

const absenceEffect = () => {
  const code = codeOnly(table);
  const start = code.indexOf("const previousRows = lastRowsRef.current;");
  assert.ok(start > 0, "the absence-aware effect exists");
  const end = code.indexOf("}, [rows, loading, error, selectedUser]);", start);
  assert.ok(end > start, "the effect closes");
  return code.slice(start, end + "}, [rows, loading, error, selectedUser]);".length);
};

test("the absence notice is stated once and rendered as a status", () => {
  assert.match(
    table,
    /MODAL_ABSENT_NOTICE =\s*\n?\s*"The student's information has changed and is no longer in the current results\."/
  );
  assert.match(
    codeOnly(table),
    /\{modalNotice && !loading && !error && \(\s*<div role="status"/,
    "the notice is visible and announced, and only for a completed page"
  );
});

test("absence is only acted on for a completed page published by a mutation refresh", () => {
  const effect = absenceEffect();
  assert.match(effect, /if \(loading\) return;/, "a loading page is never evidence of absence");
  assert.match(effect, /if \(error\) \{/, "a failed refresh is never evidence of absence");
  assert.match(
    effect,
    /const refreshFollowedMutation = awaitingMutationRefreshRef\.current;/,
    "the page must belong to a mutation refresh"
  );
  assert.match(effect, /if \(!refreshFollowedMutation\) return;/, "an unrelated read cannot close the modal");
  assert.match(effect, /if \(previousRows === rows\) return;/, "the same page re-rendered is not a new result");
  assert.ok(
    effect.indexOf("if (loading) return;") < effect.indexOf("MODAL_ABSENT_NOTICE"),
    "every guard precedes the close"
  );
  assert.ok(
    effect.indexOf("if (error) {") < effect.indexOf("MODAL_ABSENT_NOTICE"),
    "a failure cannot close the modal"
  );
});

test("every confirmed mutation marks the refresh it triggers", () => {
  for (const name of ["onToggleBlockUser", "onChangeStatus", "saveAllData"]) {
    assert.match(
      codeOnly(functionBody(table, name)),
      /refreshAfterMutation\(\)/,
      `${name} refreshes through the marker`
    );
  }
  const helper = codeOnly(functionBody(table, "refreshAfterMutation"));
  assert.match(helper, /awaitingMutationRefreshRef\.current = true;/, "the refresh is marked");
  assert.match(helper, /onMutationSuccess\(\);/, "the dashboard still re-reads the query");
  assert.equal(
    (codeOnly(table).match(/onMutationSuccess\(\)/g) || []).length,
    1,
    "no mutation refreshes around the marker"
  );
});

test("an absence close invalidates the modal identity before it disappears", () => {
  const effect = absenceEffect();
  assert.match(effect, /detailsTicket\.current \+= 1;/, "the generation is retired");
  assert.match(effect, /setSelectedUser\(null\)/);
  assert.match(effect, /setIsModalOpen\(false\)/);
  assert.match(effect, /setSubmittedItems\(\[\]\)/, "the history is cleared with the identity");
  assert.match(effect, /setLastMock\(null\)/);
  assert.match(effect, /setModalNotice\(MODAL_ABSENT_NOTICE\)/);
});

/* =========================
   Executed: the page the absence logic relies on
   ========================= */

test("the previous page survives a loading state and a failure, so absence only follows a completion", async () => {
  const h = harness();
  const query = q({ pageSize: 10 });
  const first = h.controller.request(query);
  h.call(0).resolve({ data: listPayload(query, { users: [row("a")], total: 1 }) });
  await first;
  const servedUsers = h.last().result.users;
  assert.equal(servedUsers.length, 1);

  // A refresh keeps the old rows while it is in flight ...
  const refresh = h.controller.refresh();
  assert.equal(h.last().loading, true, "the refresh is loading");
  assert.equal(h.last().result.users, servedUsers, "rows are retained while loading");

  // ... and after a failure. Only a completion can change the rows.
  h.call(1).reject(new Error("read failed"));
  await refresh;
  assert.equal(h.last().error, students.STUDENT_LIST_ERROR_MESSAGE);
  assert.equal(h.last().loading, false);
  assert.equal(h.last().result.users, servedUsers, "rows are retained after a failure");
});

test("every successful page is a new array, so a new result is distinguishable", async () => {
  const h = harness();
  const query = q({ pageSize: 10 });
  const first = h.controller.request(query);
  h.call(0).resolve({ data: listPayload(query, { users: [row("a")], total: 1 }) });
  await first;
  const firstUsers = h.last().result.users;

  const second = h.controller.refresh();
  h.call(1).resolve({ data: listPayload(query, { users: [row("a")], total: 1 }) });
  await second;
  assert.notEqual(h.last().result.users, firstUsers, "the completed page is a new array");
  assert.equal(h.last().result.users[0]._id, "a", "with the freshest row");
});

test("no management endpoint, payload or new request shape was introduced", () => {
  const code = codeOnly(table);
  const endpoints = [
    "/api/v1/user/${userId}",
    "/api/v1/user/block/${userId}",
    "/api/v1/user/status/${_id}",
    "/api/v1/user/update-multiple/${targetUserId}",
    "/api/v1/user/update-one/${targetUserId}",
  ];
  for (const endpoint of endpoints) {
    assert.ok(code.includes(endpoint), `unchanged endpoint: ${endpoint}`);
  }
  assert.match(
    codeOnly(functionBody(table, "saveAllData")),
    /const targetUserId = selectedUser\._id;/,
    "the captured student id is the one written to"
  );
  assert.equal(/http\.(patch|delete)\(/.test(code), false, "no new verb is used");
  assert.equal(
    (code.match(/http\.(get|put)\(/g) || []).length,
    endpoints.length,
    "exactly the same five call sites as before"
  );
});
