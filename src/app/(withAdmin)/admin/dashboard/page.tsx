"use client";

import http from "@/lib/http";
import { useEffect, useState } from "react";
import DonutChart from "@/components/DonutChart";
import TableAdmin, { User as AdminUser } from "@/components/tableAdmin";
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import { motion } from "framer-motion";
import { API_BASE } from "@/lib/config";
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

/* =========================
   Types
   ========================= */

// Reuse/admin user shape (same fields used by TableAdmin)
type UserDoc = AdminUser;

/* =========================
   Component
   ========================= */

const DashboardPage = () => {
  /* -------- Table rows: still the legacy bulk request (P1-F replaces it) -------- */
  const [allUsers, setAllUsers] = useState<UserDoc[]>([]);
  const [tableLoading, setTableLoading] = useState<boolean>(true);

  /* -------- KPI cards: population-wide statistics (P1-E) -------- */
  const [statsState, setStatsState] = useState<AdminStatsState>(() => initialAdminStatsState());
  const [statsController] = useState(() =>
    createAdminStatsController({ client: http, onChange: setStatsState })
  );
  // Day and month selections are independent: one picker each, never shared.
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [selectedMonthKey, setSelectedMonthKey] = useState<string>("");

  /* -------- Fetch the table's rows (unchanged contract for TableAdmin) -------- */
  useEffect(() => {
    const ctrl = new AbortController();

    (async () => {
      try {
        setTableLoading(true);

        // Unchanged legacy request: the table keeps its existing rows and
        // loading contract until P1-F migrates it. This request no longer feeds
        // any KPI card.
        const { data } = await http.get(`${API_BASE}/api/v1/admin/users`, {
          params: {
            page: 1,
            limit: 1000,
            role: "user",
          },
          signal: ctrl.signal,
        });

        // Still filter by role on client for extra safety
        const batch: UserDoc[] = (data?.users || []).filter(
          (u: UserDoc) => u.role === "user"
        );

        // De-duplicate by _id in case the server ever returns duplicates
        const seen = new Set<string>();
        const unique: UserDoc[] = [];
        for (const u of batch) {
          const id = String(u._id);
          if (!seen.has(id)) {
            seen.add(id);
            unique.push(u);
          }
        }

        setAllUsers(unique);
      } catch (err: any) {
        if (err?.name !== "CanceledError") {
          console.error("Failed to load users:", err?.message || err);
        }
      } finally {
        setTableLoading(false);
      }
    })();

    return () => {
      ctrl.abort();
    };
  }, []);

  /* -------- Initial statistics: one request, server Dhaka defaults -------- */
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

  /* -------- Handlers -------- */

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

  /* -------- Derived KPI values -------- *
   * A card only renders a count that belongs to the current selection. While a
   * request is in flight for a new selection its card shows no number, so the
   * previous selection's count is never presented as the new one. A failed
   * request shows no number and a visible error, never a zero. */
  const stats: AdminStats | null = statsState.stats;
  const dayKey = selectedDate ? calendarDayKeyFromLocalDate(selectedDate) : null;
  const dayValue =
    selectedDate === null ? 0 : stats && stats.dayKey === dayKey ? stats.dayCount : null;
  const monthValue =
    stats && selectedMonthKey !== "" && stats.monthKey === selectedMonthKey
      ? stats.monthCount
      : null;
  const totalValue = stats ? stats.totalStudents : null;
  const monthLabel = monthLabelFromKey(selectedMonthKey || (stats ? stats.monthKey : ""));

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

          {tableLoading && (
            <div className="text-[11px] mt-1.5 text-slate-500 text-center">
              Loading all users…
            </div>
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
          {/* Single source of data for TableAdmin */}
          <TableAdmin rows={allUsers} externalLoading={tableLoading} />
        </div>
      </div>
    </div>
  );
};

export default DashboardPage;
