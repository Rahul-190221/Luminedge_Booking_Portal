"use client";

import http from "@/lib/http";
import { useEffect, useMemo, useRef, useState } from "react";
import DonutChart from "@/components/DonutChart";
import TableAdmin from "@/components/tableAdmin";
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import { motion } from "framer-motion";
import {
  ADMIN_STATS_ERROR_MESSAGE,
  calendarDayKeyFromLocalDate,
  calendarMonthKeyFromLocalDate,
  createAdminStatsController,
  initialAdminStatsState,
  localDateFromCalendarDayKey,
  localDateFromCalendarMonthKey,
  monthLabelFromKey,
  type AdminStats,
  type AdminStatsState,
} from "@/lib/adminStats";
import {
  DEFAULT_STUDENT_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  createStudentListController,
  initialStudentListState,
  resolveSearchTransition,
  type StudentAccountState,
  type StudentListQuery,
  type StudentListState,
  type StudentStatusFilter,
} from "@/lib/adminStudents";

/* =========================
   Component
   ========================= */

const DashboardPage = () => {
  /* -------- KPI cards: population-wide statistics (P1-E) -------- */
  const [statsState, setStatsState] = useState<AdminStatsState>(() => initialAdminStatsState());
  const [statsController] = useState(() =>
    createAdminStatsController({ client: http, onChange: setStatsState })
  );
  // Day and month selections are independent: one picker each, never shared.
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedMonthKey, setSelectedMonthKey] = useState<string>("");

  /* -------- Student table: one authoritative server-side query (P1-F) -------- */
  // The raw box and the effective (debounced) search are separate on purpose:
  // typing stays immediate while the request only follows the settled value.
  const [searchInput, setSearchInput] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [status, setStatus] = useState<StudentStatusFilter>("all");
  const [accountState, setAccountState] = useState<StudentAccountState>("all");
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<StudentListQuery["pageSize"]>(
    DEFAULT_STUDENT_PAGE_SIZE
  );
  // The first render already represents "a request is about to be issued", so
  // the empty table is never shown as if it were a completed empty search.
  const [listState, setListState] = useState<StudentListState>(() =>
    initialStudentListState(true)
  );
  const [listController] = useState(() =>
    createStudentListController({
      client: http,
      onChange: (next) => {
        setListState(next);
        // The backend may correct an out-of-range page. Adopt the page it
        // actually served; the request effect skips it because the controller
        // already holds that exact result.
        const served = next.result;
        if (served) {
          setPage((current) => (served.page !== current ? served.page : current));
        }
      },
    })
  );

  const query = useMemo<StudentListQuery>(
    () => ({ search, status, accountState, page, pageSize }),
    [search, status, accountState, page, pageSize]
  );

  // Latest effective query for the debounce callback, so a filter changed
  // during the debounce window is not reverted when the timer fires.
  const queryRef = useRef<StudentListQuery>(query);
  useEffect(() => {
    queryRef.current = query;
  }, [query]);

  /* -------- Statistics: initial request uses the server's Dhaka defaults -------- */
  useEffect(() => {
    let active = true;

    (async () => {
      // No date/month is sent, so both defaults come from one server-side
      // Asia/Dhaka reference instant and the browser clock is never trusted.
      const initial = await statsController.request(null, null);
      if (!active || !initial) return;
      // Adopt the server's calendar selection for the pickers. A user pick made
      // while this request was in flight wins.
      setSelectedDate((current) => current ?? localDateFromCalendarDayKey(initial.dayKey));
      setSelectedMonthKey((current) => current || initial.monthKey);
    })();

    return () => {
      active = false;
      statsController.cancel();
    };
  }, [statsController]);

  /* -------- Search box: 400 ms debounce, one coherent transition -------- */
  useEffect(() => {
    const timer = setTimeout(() => {
      // Validate the settled value exactly as the backend will. An unusable
      // term is reported and never sent, so the effective search does not
      // silently become something the user did not type.
      const transition = resolveSearchTransition(searchInput, queryRef.current);
      if (!transition.ok) {
        setSearchError(transition.message);
        return;
      }
      setSearchError(null);
      // Search and the page reset land in the same render, so no request is
      // ever issued with the new search and the previous page.
      setSearch(transition.query.search);
      setPage(transition.query.page);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [searchInput]);

  /* -------- List request: follows the effective query only -------- */
  useEffect(() => {
    if (listController.matchesServed(query)) return;
    void listController.request(query);
  }, [listController, query]);

  // Cancel an in-flight list request when the page unmounts.
  useEffect(() => {
    return () => listController.cancel();
  }, [listController]);

  /* -------- Statistics handlers -------- */

  const handleDateChange = (date: Date | null) => {
    setSelectedDate(date);
    // A cleared selection shows 0 for that explicit choice and sends no
    // request, so the server never answers a date nobody picked.
    if (!date) return;
    const dayKey = calendarDayKeyFromLocalDate(date);
    if (!dayKey) return;
    // The month selection is untouched, so its card keeps its own count.
    void statsController.request(dayKey, selectedMonthKey || null);
  };

  const handleMonthChange = (date: Date | null) => {
    // Existing behaviour preserved: a cleared month picker falls back to the
    // current month instead of producing an empty parameter.
    const monthKey = date
      ? calendarMonthKeyFromLocalDate(date)
      : selectedMonthKey || calendarMonthKeyFromLocalDate(new Date());
    if (!monthKey) return;
    setSelectedMonthKey(monthKey);
    const dayKey = selectedDate ? calendarDayKeyFromLocalDate(selectedDate) : null;
    // With the day cleared the date parameter is omitted; the response's
    // default-day count is ignored below because no day is selected.
    void statsController.request(dayKey, monthKey);
  };

  const handleRetryStats = async () => {
    const dayKey = selectedDate ? calendarDayKeyFromLocalDate(selectedDate) : null;
    const monthKey = selectedMonthKey || null;
    const retried = await statsController.request(dayKey, monthKey);
    if (!retried) return;
    setSelectedMonthKey((current) => current || retried.monthKey);
    if (!monthKey) {
      // First successful response: adopt the day too, unless one is already
      // selected. A deliberately cleared day is never re-adopted.
      setSelectedDate((current) => current ?? localDateFromCalendarDayKey(retried.dayKey));
    }
  };

  /* -------- Table handlers -------- */

  const handleSearchInputChange = (value: string) => setSearchInput(value);

  const handleStatusChange = (value: StudentStatusFilter) => {
    setStatus(value);
    // Resetting the page here (not in a later effect) keeps the change to one
    // effective query, so no request is issued with the old page.
    setPage(1);
  };

  const handleAccountStateChange = (value: StudentAccountState) => {
    setAccountState(value);
    setPage(1);
  };

  const handlePageChange = (next: number) => setPage(Math.max(1, next));

  const handlePageSizeChange = (size: StudentListQuery["pageSize"]) => {
    setPageSize(size);
    setPage(1);
  };

  const handleRetryList = () => {
    void listController.retry();
  };

  // A confirmed mutation re-reads the current server query, so the rows and the
  // matching count follow the change and the active filters are preserved.
  const handleMutationSuccess = () => {
    void listController.refresh();
  };

  /* -------- Derived KPI values -------- *
   * A card only renders a count that belongs to the current selection. While a
   * request is in flight for a new selection its card shows no number, so the
   * previous selection's count is never presented as the new one. A failed
   * request shows no number and a visible error, never a zero. */
  const stats: AdminStats | null = statsState.stats;
  const dayKey = selectedDate ? calendarDayKeyFromLocalDate(selectedDate) : null;
  const dayMatches = Boolean(stats && selectedDate !== null && stats.dayKey === dayKey);
  const dayValue = selectedDate === null ? 0 : dayMatches ? (stats as AdminStats).dayCount : null;
  const monthMatches = Boolean(stats && selectedMonthKey !== "" && stats.monthKey === selectedMonthKey);
  const monthValue = monthMatches ? (stats as AdminStats).monthCount : null;
  const totalValue = stats ? stats.totalStudents : null;
  const monthLabel = monthLabelFromKey(selectedMonthKey || (stats ? stats.monthKey : ""));

  /**
   * The shared DonutChart renders "No Data" for a zero, and it cannot be
   * changed in this slice (LUM-I60). This note is what makes a *verified* zero
   * distinguishable from loading, failure or unavailable data, and it labels a
   * retained figure after a failed same-selection refresh.
   */
  const cardNote = (value: number | null, retrieved: boolean): string | null => {
    if (value === null || !retrieved) return null;
    if (statsState.error) return "Last successful value";
    if (value === 0) return "Verified 0";
    return null;
  };

  const dayNote = cardNote(dayValue, dayMatches);
  const monthNote = cardNote(monthValue, monthMatches);
  const totalNote = cardNote(totalValue, stats !== null);

  const rows = listState.result ? listState.result.users : [];
  const total = listState.result ? listState.result.total : 0;
  const totalPopulation = listState.result ? listState.result.totalPopulation : 0;
  const totalPages = listState.result ? listState.result.totalPages : 1;
  const hasMore = listState.result ? listState.result.hasMore : false;

  /* =========================
     UI (compact KPI cards)
     ========================= */
  return (
    <div className="w-full max-w-[1500px] mx-auto p-0 sm:p-1">
      <motion.h1
        className="text-[20px] sm:text-2xl font-semibold text-slate-900 tracking-[-0.01em] mb-0 sm:mb-0"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: "easeOut" }}
      >
        Overview
      </motion.h1>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1 sm:gap-2">
        {/* Daily Booking Requests */}
        <div className="bg-white border border-slate-200/70 shadow-sm hover:shadow-md transition-shadow rounded-lg p-2 sm:p-2 text-slate-900">
          <div className="text-[14px] font-semibold tracking-[-0.01em] mb-0">
            Booking Requests by Date
          </div>

          <div className="flex items-center justify-center">
            <div className="origin-center scale-[0.85] sm:scale-90">
              <DonutChart completedCount={dayValue} totalCount={dayValue || 1} />
            </div>
          </div>

          {dayNote && (
            <div className="text-[11px] mt-1 text-slate-500 text-center">{dayNote}</div>
          )}

          <div className="mt-1.5 flex items-center justify-center gap-1">
            <label
              htmlFor="datePicker"
              className="text-[13px] font-medium  text-slate-900"
            >
              Select Date:
            </label>
            <DatePicker
              id="datePicker"
              selected={selectedDate}
              onChange={handleDateChange}
              aria-label="Select date"
              className="w-[170px] border border-slate-200 rounded px-2 py-1.5 text-[12px]  text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-100 focus:border-indigo-300"
              placeholderText="Select a date"
            />
          </div>
        </div>

        {/* Monthly Booking Requests */}
        <div className="bg-white border border-slate-200/70 shadow-sm hover:shadow-md transition-shadow rounded-lg p-2 sm:p-2 text-slate-900">
          <div className="text-[14px] font-semibold tracking-[-0.01em] mb-1">
            {monthLabel ? `${monthLabel} Booking Requests` : "Monthly Booking Requests"}
          </div>

          <div className="flex items-center justify-center">
            <div className="origin-center scale-[0.85] sm:scale-90">
              <DonutChart completedCount={monthValue} totalCount={monthValue || 1} />
            </div>
          </div>

          {monthNote && (
            <div className="text-[11px] mt-1 text-slate-500 text-center">{monthNote}</div>
          )}

          <div className="mt-1.5 flex items-center justify-center gap-1">
            <label
              htmlFor="monthPicker"
              className="text-[13px] font-medium  text-slate-900"
            >
              Select Month:
            </label>
            <DatePicker
              id="monthPicker"
              selected={selectedMonthKey ? localDateFromCalendarMonthKey(selectedMonthKey) : null}
              onChange={handleMonthChange}
              dateFormat="MMMM, yyyy"
              showMonthYearPicker
              aria-label="Select month"
              className="w-[170px] border border-slate-200 rounded px-2 py-1.5 text-[12px]  text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-100 focus:border-indigo-300"
              placeholderText="Select a month"
            />
          </div>
        </div>

        {/* Total Users */}
        <div className="bg-white border border-slate-200/70 shadow-sm hover:shadow-md transition-shadow rounded-lg p-2 sm:p-2 text-slate-900">
          <div className="text-[14px] font-semibold tracking-[-0.01em] mb-1">
            Total Users
          </div>

          <div className="flex items-center justify-center">
            <div className="origin-center scale-[0.85] sm:scale-90">
              <DonutChart
                completedCount={totalValue}
                totalCount={totalValue || 1}
                label="Users"
              />
            </div>
          </div>

          {totalNote && (
            <div className="text-[11px] mt-1 text-slate-500 text-center">{totalNote}</div>
          )}
        </div>
      </div>

      {/* Statistics status: loading is announced, a failure is visible and
          retryable, and neither is ever disguised as a count of zero. */}
      <div
        className="flex min-h-[18px] items-center justify-center gap-2 px-1 text-[11px] text-slate-500"
        aria-live="polite"
      >
        {statsState.loading ? (
          <span>Loading statistics…</span>
        ) : statsState.error ? (
          <>
            <span className="text-red-600">{ADMIN_STATS_ERROR_MESSAGE}</span>
            <button
              type="button"
              onClick={handleRetryStats}
              className="font-medium text-indigo-600 underline hover:text-indigo-700"
            >
              Retry
            </button>
          </>
        ) : null}
      </div>

      <div className="mt-1 sm:mt-1 bg-white border border-slate-200/70 shadow-sm rounded-xl">
        <div className="p-1 sm:p-1 overflow-x-auto">
          {/* The dashboard owns the query; the table renders exactly one page. */}
          <TableAdmin
            query={query}
            searchInput={searchInput}
            searchError={searchError}
            rows={rows}
            loading={listState.loading}
            error={listState.error}
            notice={listState.notice}
            total={total}
            totalPopulation={totalPopulation}
            totalPages={totalPages}
            hasMore={hasMore}
            onSearchInputChange={handleSearchInputChange}
            onStatusChange={handleStatusChange}
            onAccountStateChange={handleAccountStateChange}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
            onRetry={handleRetryList}
            onMutationSuccess={handleMutationSuccess}
          />
        </div>
      </div>
    </div>
  );
};

export default DashboardPage;
