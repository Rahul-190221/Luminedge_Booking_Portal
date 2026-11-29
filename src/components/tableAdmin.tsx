"use client";
import http from "@/lib/http";
import { API_BASE } from "@/lib/config";
import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AiOutlineEye } from "react-icons/ai";
import { FiDownload } from "react-icons/fi";
import { formatPrettyDate } from "@/app/utils/time";
import {
  STUDENT_ACCOUNT_STATES,
  STUDENT_PAGE_SIZES,
  STUDENT_STATUS_FILTERS,
  type StudentAccountState,
  type StudentListQuery,
  type StudentRow,
  type StudentStatusFilter,
} from "@/lib/adminStudents";

// The Admin row shape is owned by the list contract (P1-F). The previous local
// interface required `paymentStatus`, `status` and `isDeleted`, which the
// approved projection does not guarantee (no paymentStatus; historical records
// may lack a status; contactNo can be a number or a string).
export type User = StudentRow;

/**
 * Shown when the student whose modal is open is no longer part of the current
 * result after a confirmed mutation refreshed the page (P1-H-C1 / LUM-I65).
 * The modal is closed instead of keeping the snapshot it was opened with, so a
 * status that no longer matches the row is never displayed as current.
 */
export const MODAL_ABSENT_NOTICE =
  "The student's information has changed and is no longer in the current results.";

// ✅ Define Table Item Interface
interface ItemType {
  mockType: string;
  testType: string;
  testSystem: string;
  mock: string;
  transactionId: string;
  mrValidation: string;
  mrValidationExpiry?: string;
  isEditing?: boolean;
}


/**
 * Controlled server-side table contract (P1-F).
 *
 * The dashboard owns the authoritative query state and the request lifecycle;
 * this component owns only modal/editor state. `rows` is always exactly the
 * current server page: it is never filtered, sliced or extended here.
 */
interface TableAdminProps {
  query: StudentListQuery;
  searchInput: string;
  searchError: string | null;
  rows: StudentRow[];
  loading: boolean;
  error: string | null;
  /** Non-error explanation of a bounded page correction (P1-G). */
  notice?: string | null;
  total: number;
  totalPopulation: number;
  totalPages: number;
  hasMore: boolean;
  onSearchInputChange: (value: string) => void;
  onStatusChange: (value: StudentStatusFilter) => void;
  onAccountStateChange: (value: StudentAccountState) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: StudentListQuery["pageSize"]) => void;
  onRetry: () => void;
  onMutationSuccess: () => void;
}

const TableAdmin = ({
  query,
  searchInput,
  searchError,
  rows,
  loading,
  error,
  notice,
  total,
  totalPopulation,
  totalPages,
  hasMore,
  onSearchInputChange,
  onStatusChange,
  onAccountStateChange,
  onPageChange,
  onPageSizeChange,
  onRetry,
  onMutationSuccess,
}: TableAdminProps) => {
  const [selectedUser, setSelectedUser] = useState<StudentRow | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [mock, setMock] = useState<string>("");
  const [mockType, setMockType] = useState<string>("");
  const [transactionId, setTransactionId] = useState<string>("");
  const [testType, setTestType] = useState<string>("");
  const [testSystem, setTestSystem] = useState<string>("");
  const [lastMock, setLastMock] = useState<ItemType | null>(null);
  // Identity guard for the details request (P1-G): only the ticket that belongs
  // to the currently selected student may publish. A slow response for a
  // previously selected student, or one that arrives after the modal closed,
  // must never be shown under another student.
  const detailsTicket = useRef(0);
  // One in-flight mutation per row, and one save at a time: a double click must
  // not submit the same write twice (P1-G).
  const pendingRowsRef = useRef<Set<string>>(new Set());
  const [pendingRowIds, setPendingRowIds] = useState<string[]>([]);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  // The last page the dashboard published. A modal may only be closed for
  // absence when a *new* completed page arrives; the dashboard keeps the
  // previous rows while a request loads or fails, so a re-render of the same
  // page must never be mistaken for an empty result (P1-H-C1 / LUM-I65).
  const lastRowsRef = useRef<StudentRow[] | null>(null);
  // Set when a confirmed mutation asks the dashboard to refresh the current
  // query. Absence is only acted on for the page that refresh publishes, never
  // for an unrelated read (P1-H-C1 / LUM-I65).
  const awaitingMutationRefreshRef = useRef(false);
  // Visible, non-error explanation for closing the modal after its student left
  // the current result. Kept separate from the dashboard's page-correction
  // `notice` prop, which this component does not own.
  const [modalNotice, setModalNotice] = useState<string | null>(null);
  // A confirmed mutation refreshes the server page; the open modal must follow
  // the refreshed row (Purchased / Remaining / Status) instead of keeping the
  // snapshot it was opened with. When the refreshed page no longer contains the
  // student, the modal is closed with a notice rather than showing stale data.
  useEffect(() => {
    const previousRows = lastRowsRef.current;
    lastRowsRef.current = rows;

    if (!selectedUser) {
      awaitingMutationRefreshRef.current = false;
      return;
    }

    const fresh = rows.find((candidate) => candidate._id === selectedUser._id);
    // A loading page, a failed refresh or an unchanged page is never evidence of
    // absence: the dashboard retains its previous result in all three cases.
    if (loading) return;
    if (error) {
      awaitingMutationRefreshRef.current = false;
      return;
    }
    if (fresh) {
      awaitingMutationRefreshRef.current = false;
      if (fresh !== selectedUser) setSelectedUser(fresh);
      return;
    }

    // Absence is only actionable for the page a confirmed mutation refresh
    // published, and only once per published page.
    const refreshFollowedMutation = awaitingMutationRefreshRef.current;
    awaitingMutationRefreshRef.current = false;
    if (!refreshFollowedMutation) return;
    if (previousRows === rows) return;

    // Invalidate the modal identity and close it. The student is not in the
    // authoritative current result, so the opening snapshot must not be shown.
    detailsTicket.current += 1;
    setSelectedUser(null);
    setIsModalOpen(false);
    setSubmittedItems([]);
    setLastMock(null);
    setModalNotice(MODAL_ABSENT_NOTICE);
  }, [rows, loading, error, selectedUser]);

  const [items, setItems] = useState<ItemType[]>([
    {
      mockType: "",
      testType: "",
      testSystem: "",
      mock: "",
      transactionId: "",
      mrValidation: "",
    },
  ]);
  const [submittedItems, setSubmittedItems] = useState<ItemType[]>([]);

  // Server-side table state (P1-F): the dashboard owns the query, this
  // component owns only modal/editor state. Rows arrive already filtered,
  // paginated and sliced by the backend - there is no local list state.

  // ✅ Mock System Options (kept as-is)
  const mockSystemOptions: Record<string, string[]> = {
    IELTS: ["N/A", "Academic", "General Training"],
    GRE: ["PowerPrep", "TCY"],
    TOEFL: ["TCY"],
    "Pearson PTE": ["AIWAS", "TCY", "Alfa"],
  };

  const fetchUserMockData = async (userId: string, ticket: number) => {
    try {
      const response = await http.get(`${API_BASE}/api/v1/user/${userId}`);
      // A newer selection (or a closed modal) owns the panel now.
      if (ticket !== detailsTicket.current) return;
      if (response.status === 200 && response.data.success) {
        setSubmittedItems(response.data.mocks || []);
        setLastMock(response.data.lastMock || null);
      } else {
        setSubmittedItems([]);
        setLastMock(null);
        toast.error("No mock data found for this user.");
      }
    } catch (error) {
      if (ticket !== detailsTicket.current) return;
      console.error("Error fetching user mock data:", error);
      toast.error("Failed to load user mock data.");
    }
  };

  const onViewDetails = (user: User) => {
    // A new ticket invalidates every earlier details request, and the previous
    // student's history is cleared before the new one is displayed. The ticket
    // also starts a new modal identity generation for save publications.
    detailsTicket.current += 1;
    setSelectedUser(user);
    setIsModalOpen(true);
    setSubmittedItems([]);
    setLastMock(null);
    // A notice about a previous selection belongs to that selection only.
    setModalNotice(null);
    fetchUserMockData(user._id, detailsTicket.current);
  };

  // ✅ Close Modal
  const closeModal = () => {
    detailsTicket.current += 1;
    setSelectedUser(null);
    setIsModalOpen(false);
    setSubmittedItems([]);
    setLastMock(null);
    setModalNotice(null);
  };

  const updateItem = (index: number, field: keyof ItemType, value: string) => {
    setItems((prevItems) =>
      prevItems.map((item, i) => (i === index ? { ...item, [field]: value } : item))
    );
  };
  const updateSubmittedItem = (index: number, field: keyof ItemType, value: string) => {
    setSubmittedItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [field]: value } : item))
    );
  };

  const toggleEditSubmittedItem = (index: number) => {
    setSubmittedItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, isEditing: !item.isEditing } : item))
    );
  };

  // ✅ Add/Remove Row
  const addItem = () => {
    setItems((prev) => [
      ...prev,
      {
        mockType: "",
        testType: "",
        testSystem: "",
        mock: "",
        transactionId: "",
        mrValidation: "",
      },
    ]);
  };
  const removeItem = (index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  // One mutation at a time per row: a second click on the same row while its
  // write is pending is ignored (the button is also disabled while pending), so
  // one intended action can never become two writes or two refreshes.
  const startRowMutation = (id: string): boolean => {
    if (pendingRowsRef.current.has(id)) return false;
    pendingRowsRef.current.add(id);
    setPendingRowIds([...pendingRowsRef.current]);
    return true;
  };
  const endRowMutation = (id: string): void => {
    pendingRowsRef.current.delete(id);
    setPendingRowIds([...pendingRowsRef.current]);
  };

  // A confirmed mutation re-reads the current server query. Marking the refresh
  // lets the modal distinguish "the student left the result because of this
  // mutation" from "a read happened to arrive" (P1-H-C1 / LUM-I65).
  const refreshAfterMutation = (): void => {
    awaitingMutationRefreshRef.current = true;
    onMutationSuccess();
  };

  // Block/Unblock. The row object is passed in because there is no local list
  // to look it up in any more. A successful mutation refreshes the authoritative
  // server query, so the matching count and the row set follow the change (a
  // blocked student disappears from an "Unblocked" filter).
  const onToggleBlockUser = async (user: StudentRow) => {
    const userId = user._id;
    const newStatus = user.isDeleted ? "active" : "blocked";
    if (!startRowMutation(userId)) return;
    try {
      await http.put(`${API_BASE}/api/v1/user/block/${userId}`, {
        isDeleted: !user.isDeleted,
      });
      toast.success(`User ${newStatus} successfully`);
      refreshAfterMutation();
    } catch (error) {
      console.error("Error toggling user block status:", error);
      toast.error("Failed to toggle user block status");
    } finally {
      endRowMutation(userId);
    }
  };

  const onChangeStatus = async (_id: string, value: string) => {
    if (!startRowMutation(_id)) return;
    try {
      const response = await http.put(`${API_BASE}/api/v1/user/status/${_id}`, {
        status: value,
      });

      if (response.status === 200) {
        toast("✅ User status updated successfully!");
        // A status change alters both the row and the matching count of a
        // status-filtered query, so the server query is refreshed.
        refreshAfterMutation();
      } else {
        throw new Error(`Unexpected response: ${response.status}`);
      }
    } catch (error: any) {
      console.error("❌ Error updating user status:", error);
      const errorMessage =
        error.response?.data?.message ||
        `⚠ Failed to update status (Error: ${error.code})`;
      toast.error(errorMessage);
    } finally {
      endRowMutation(_id);
    }
  };

  // MR expiry helper
  const getFutureISODate = (duration: string): string => {
    if (!duration || typeof duration !== "string") return new Date().toISOString();
    const [valueStr, unit] = duration.trim().split(" ");
    const value = parseInt(valueStr);
    if (isNaN(value) || !unit) return new Date().toISOString();
    const now = new Date();
    switch (unit.toLowerCase()) {
      case "minute":
      case "minutes":
        now.setMinutes(now.getMinutes() + value);
        break;
      case "day":
      case "days":
        now.setDate(now.getDate() + value);
        break;
      case "month":
      case "months":
        now.setMonth(now.getMonth() + value);
        break;
      default:
        return new Date().toISOString();
    }
    return now.toISOString();
  };

  const saveAllData = async () => {
    if (!selectedUser) return;
    // Deterministic guard: a ref is checked synchronously, so two clicks in the
    // same tick cannot both start this multi-write workflow.
    if (savingRef.current) return;

    // The mutation and every publication it makes belong to the modal that
    // started it. `detailsTicket` is bumped whenever the modal opens or closes
    // (including reopening the same student), so a save that completes after
    // its modal went away must publish nothing into whichever modal is open by
    // then (P1-H-C1 / LUM-I64). The student id is captured for the same reason:
    // the running save keeps writing to the student the Admin acted on.
    const targetUserId = selectedUser._id;
    const saveTicket = detailsTicket.current;
    const isOriginatingModal = () => detailsTicket.current === saveTicket;

    savingRef.current = true;
    setSaving(true);

    // Mock entitlements appear on the row and in the details modal; a confirmed
    // save refreshes the server page once, after every write has settled.
    let mutated = false;

    try {
      const newItems = items.filter(
        (item) =>
          item.mockType &&
          item.testType &&
          item.mock &&
          item.transactionId &&
          item.mrValidation
      );

      if (newItems.length > 0) {
        try {
          const response = await http.put(
            `${API_BASE}/api/v1/user/update-multiple/${targetUserId}`,
            {
              mocks: newItems.map((item) => ({
                ...item,
                mrValidationExpiry: getFutureISODate(item.mrValidation),
                mrValidation: item.mrValidation,
              })),
            }
          );
          if (response.data.success) {
            toast.success("New mock entries saved.");
            mutated = true;
            if (isOriginatingModal()) {
              setSubmittedItems((prev) => [
                ...prev,
                ...newItems.map((item) => ({ ...item, isEditing: false })),
              ]);
              setItems([
                {
                  mockType: "",
                  testType: "",
                  testSystem: "",
                  mock: "",
                  transactionId: "",
                  mrValidation: "",
                },
              ]);
            }
          }
        } catch (err) {
          toast.error("Failed to save new entries.");
        }
      }

      const editedItems = submittedItems.filter((item) => item.isEditing);

      for (const edited of editedItems) {
        try {
          const payload = {
            updatedMock: {
              mockType: edited.mockType.trim(),
              testType: edited.testType.trim(),
              testSystem: edited.testSystem?.trim() || "",
              mock: String(Math.abs(Number(edited.mock))),
              transactionId: edited.transactionId.trim(),
              mrValidation: edited.mrValidation,
              mrValidationExpiry: getFutureISODate(edited.mrValidation),
            },
            transactionId: edited.transactionId.trim(),
          };

          const res = await http.put(
            `${API_BASE}/api/v1/user/update-one/${targetUserId}`,
            payload
          );

          if (res.data.success) {
            toast.success(`Mock updated: ${edited.transactionId}`);
            mutated = true;
            if (isOriginatingModal()) {
              setSubmittedItems((prev) =>
                prev.map((item) =>
                  item.transactionId === edited.transactionId
                    ? { ...res.data.updatedMock, isEditing: false }
                    : item
                )
              );
            }
          } else {
            toast.error(`Failed to update mock: ${edited.transactionId}`);
          }
        } catch (err: any) {
          toast.error(
            `Error updating mock: ${edited.transactionId}\n${
              err.response?.data?.message || err.message
            }`
          );
        }
      }

      if (mutated) refreshAfterMutation();
    } finally {
      // Release the single-save guard in every outcome, including a modal that
      // changed while the write was in flight. Nothing here is tied to the
      // modal identity, so a stale completion can never clear a newer save's
      // state: the ref allows only one save at a time.
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      <h1 className="text-2xl font-minibold text-[#00000f] mb-2">
        🎓Students Waiting for Approval
      </h1>

      <div className="bg-gray-100 p-4 h-22 mb-3 flex flex-col sm:flex-row gap-4 py-2">
        <div className="flex items-center w-full sm:w-auto">
          <label
            htmlFor="search"
            className="mr-2 text-xs sm:text-sm md:text-base font-bold"
          >
            Search <span className="font-normal">(Name/Email)</span>:
          </label>
          <input
            type="text"
            id="search"
            value={searchInput}
            onChange={(e) => onSearchInputChange(e.target.value)}
            aria-describedby={searchError ? "searchError" : undefined}
            className="px-2 py-1 border rounded w-full sm:w-auto text-xs sm:text-sm md:text-base"
          />
          {searchError && (
            <span
              id="searchError"
              role="alert"
              className="ml-2 text-xs text-red-600"
            >
              {searchError}
            </span>
          )}
        </div>

        {/* Filter by Status */}
        <div className="flex items-center w-full sm:w-auto">
          <label
            htmlFor="statusFilter"
            className="mr-2 text-xs sm:text-sm md:text-base font-bold"
          >
            Filter by Status:
          </label>
          <select
            id="statusFilter"
            value={query.status}
            onChange={(e) => onStatusChange(e.target.value as StudentStatusFilter)}
            className="px-2 py-1 border rounded w-full sm:w-auto text-xs sm:text-sm md:text-base"
          >
            {STUDENT_STATUS_FILTERS.map((status) => (
              <option key={status} value={status}>
                {status === "all" ? "All" : status.charAt(0).toUpperCase() + status.slice(1)}
              </option>
            ))}
          </select>
        </div>

        {/* Filter by Action */}
        <div className="flex items-center w-full sm:w-auto">
          <label
            htmlFor="actionFilter"
            className="mr-2 text-xs sm:text-sm md:text-base font-bold"
          >
            Active:
          </label>
          <select
            id="actionFilter"
            value={query.accountState}
            onChange={(e) =>
              onAccountStateChange(e.target.value as StudentAccountState)
            }
            className="px-2 py-1 border rounded w-full sm:w-auto text-xs sm:text-sm md:text-base"
          >
            {STUDENT_ACCOUNT_STATES.map((state) => (
              <option key={state} value={state}>
                {state === "all" ? "All" : state.charAt(0).toUpperCase() + state.slice(1)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* One caption for the effective query: it names the population, the
          matching count and (when set) the search the rows belong to. */}
      <div className="mb-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs sm:text-sm text-[#00000f]">
        <span aria-live="polite">
          {loading
            ? "Loading students…"
            : error
            ? "Students could not be loaded."
            : `Showing ${rows.length} of ${total} matching student${
                total === 1 ? "" : "s"
              } (population ${totalPopulation})`}
        </span>
        {query.search && !loading && !error && (
          <span className="text-gray-600">Search: &quot;{query.search}&quot;</span>
        )}
      </div>
      {notice && !loading && !error && (
        <div role="status" className="mb-2 text-xs sm:text-sm text-amber-700">
          {notice}
        </div>
      )}
      {modalNotice && !loading && !error && (
        <div role="status" className="mb-2 text-xs sm:text-sm text-amber-700">
          {modalNotice}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="table-auto w-full border-collapse text-[#00000f]">
          <thead>
            <tr className="bg-[#face39]">
              <th className="px-4 py-2 text-left">Name</th>
              <th className="px-4 py-2 text-left">Enrollment Date</th>
              <th className="px-4 py-2 text-left">Status</th>
              <th className="px-4 py-2 text-left">Action</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td
                  colSpan={4}
                  className="px-4 py-6 text-center text-sm text-gray-600"
                >
                  Loading students…
                </td>
              </tr>
            )}
            {!loading && error && (
              <tr>
                <td colSpan={4} className="px-4 py-6 text-center text-sm">
                  <span className="text-red-600">{error}</span>{" "}
                  <button
                    type="button"
                    onClick={onRetry}
                    className="ml-2 font-semibold underline hover:no-underline"
                  >
                    Retry
                  </button>
                </td>
              </tr>
            )}
            {!loading && !error && rows.length === 0 && (
              <tr>
                <td
                  colSpan={4}
                  className="px-4 py-6 text-center text-sm text-gray-600"
                >
                  No users match your filters.
                </td>
              </tr>
            )}
            {!loading &&
              !error &&
              rows.map((user: User) => (
              <tr key={user._id} className="border-b">
                <td className="px-4 py-2 break-words">{user.name}</td>
                <td className="px-4 py-2 break-words">
                  {user.createdAt
                    ? formatPrettyDate(new Date(user.createdAt))
                    : "N/A"}
                </td>
                <td className="px-4 py-3 break-words">
                  <select
                    aria-label="User status"
                    value={user.status ?? ""}
                    onChange={(e) => onChangeStatus(user._id, e.target.value)}
                    disabled={pendingRowIds.includes(user._id)}
                    className={`px-2 py-1 border rounded w-full sm:w-auto text-xs sm:text-sm md:text-base font-semibold shadow-sm transition-all duration-300 ease-in-out
      ${
        user.status === "active"
          ? "bg-red-100 text-red-700 border-red-300"
          : user.status === "completed"
          ? "bg-green-100 text-green-700 border-green-300"
          : "bg-yellow-100 text-yellow-700 border-yellow-400"
      }
    `}
                  >
                    <option value="active">Active</option>
                    <option value="checked">Checked</option>
                    <option value="completed">Completed</option>
                  </select>
                </td>

                <td className="px-4 py-2 flex flex-col sm:flex-row space-y-2 sm:space-y-0 sm:space-x-4 break-words">
                  <button
                    onClick={() => onViewDetails(user)}
                    className="px-5 py-2 rounded-xl bg-[#00000f] text-white font-semibold  hover:bg-[#face39] hover:text-[#00000f] hover:shadow-xl hover:scale-105 transition-all duration-300 ease-in-out flex items-center gap-1"
                  >
                    <AiOutlineEye className="text-xl" />
                    View
                  </button>
                  <button
                    onClick={() => onToggleBlockUser(user)}
                    disabled={pendingRowIds.includes(user._id)}
                    className={`px-5 py-2 w-full sm:w-28 rounded-lg font-semibold text-sm uppercase tracking-wide transition-all duration-300 ease-in-out  flex items-center justify-center gap-1 
    ${
      user.isDeleted
        ? "bg-red-600 text-white hover:bg-red-700"
        : "bg-yellow-400 text-black hover:bg-yellow-500"
    } disabled:opacity-60 disabled:cursor-not-allowed`}
                  >
                    {pendingRowIds.includes(user._id)
                      ? "Working…"
                      : user.isDeleted
                      ? "Unblock"
                      : "Block"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination Controls - driven entirely by the server's page metadata. */}
      <div className="flex flex-col sm:flex-row justify-between items-center mt-4">
        <div className="mb-4 sm:mb-0 text-[#00000f]">
          <label htmlFor="usersPerPage" className="mr-2">
            Users per page:
          </label>
          <select
            id="usersPerPage"
            value={query.pageSize}
            onChange={(e) =>
              onPageSizeChange(Number(e.target.value) as StudentListQuery["pageSize"])
            }
            className="px-2 py-1 border rounded w-full sm:w-auto"
          >
            {STUDENT_PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
        <div className="flex space-x-2 text-[#00000f]">
          <button
            onClick={() => onPageChange(query.page - 1)}
            disabled={loading || query.page <= 1}
            className="px-2 py-1 bg-gray-300 rounded hover:bg-gray-400 text-[#00000f] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Previous
          </button>
          <span className="mx-2">
            Page {query.page} / {totalPages}
          </span>
          <button
            onClick={() => onPageChange(query.page + 1)}
            disabled={loading || !hasMore}
            className="px-2 py-1 bg-gray-300 rounded hover:bg-gray-400 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Next
          </button>
        </div>
      </div>

      {/* Modal for User Details */}
      {isModalOpen && selectedUser && (
        <div className="fixed inset-0 flex items-center justify-center bg-gray-700 bg-opacity-50 z-50">
          <div className="bg-white p-5 rounded-lg shadow-lg w-full sm:w-3/4 flex flex-col sm:flex-row gap-5">
            {/* User Details Section */}
            <div className="w-full sm:w-[25%] bg-white rounded-xl shadow-md p-2 border border-gray-300">
              <h2 className="text-2xl font-semibold text-[#00000f] mb-1">
                👤User Details
              </h2>
              <div className="space-y-1 text-sm text-[#00000f]">
                <p>
                  <strong>Name:</strong> {selectedUser?.name || "N/A"}
                </p>
                <p>
                  <strong>Email:</strong> {selectedUser?.email || "N/A"}
                </p>
                <p>
                  <strong>Phone:</strong> {selectedUser?.contactNo || "N/A"}
                </p>
                <p>
                  <strong>Passport No:</strong> {selectedUser?.passportNumber || "N/A"}
                </p>
                <p>
                  <strong>Transaction ID:</strong>{" "}
                  {selectedUser?.transactionId || "N/A"}
                </p>
                {!submittedItems.length && (
                  <>
                    <p>
                      <strong>Test Name:</strong>{" "}
                      {selectedUser?.mockType || "N/A"}
                    </p>
                    <p>
                      <strong>Test Type:</strong>{" "}
                      {selectedUser?.testType || "N/A"}
                    </p>
                  </>
                )}
                <p>
                  <strong>Purchased:</strong>{" "}
                  {selectedUser?.totalMock ?? "N/A"}
                </p>
                <p>
                  <strong>Booked:</strong>{" "}
                  {selectedUser?.totalMock != null &&
                  selectedUser?.mock != null
                    ? Number(selectedUser?.totalMock) -
                      Number(selectedUser?.mock)
                    : "N/A"}
                </p>
                <p>
                  <strong>Remaining:</strong> {selectedUser?.mock ?? "N/A"}
                </p>
                <p>
                  <strong>Status:</strong>{" "}
                  <span
                    className={`font-semibold ${
                      selectedUser?.status === "blocked"
                        ? "text-red-500"
                        : "text-green-600"
                    }`}
                  >
                    {selectedUser?.status || "N/A"}
                  </span>
                </p>
              </div>

              {lastMock && (
                <div className="mt-0 border-t pt-3 text-sm">
                  <h3 className="text-lg font-bold mb-0">📄Latest Mock</h3>
                  <p>
                    <strong>Mock Type:</strong> {lastMock.mockType || "N/A"}
                  </p>
                  <p>
                    <strong>Test Type:</strong> {lastMock.testType || "N/A"}
                  </p>
                  <p>
                    <strong>System:</strong> {lastMock.testSystem || "N/A"}
                  </p>
                  <p>
                    <strong>Mock #:</strong> {lastMock.mock || "N/A"}
                  </p>
                  <p>
                    <strong>Txn ID:</strong>{" "}
                    {lastMock.transactionId || "N/A"}
                  </p>
                </div>
              )}
            </div>

            {/* Vertical Divider */}
            <div className="w-px bg-[#00000f]"></div>

            {/* Update User Section */}
            <div className="w-full sm:w-[78%] bg-white rounded-2xl shadow-lg border  p-2">
              <h2 className="text-2xl font-semibold text-[#00000f] mb-1">
                🛠Update User
              </h2>

              <div className="overflow-x-auto">
                <table className="table-fixed w-full border-collapse text-[#00000f]">
                  <thead>
                    <tr className="bg-yellow-300 text-gray-900 font-semibold text-center">
                      <th className="w-[13%] p-1 border border-gray-300">
                        Mock Type
                      </th>
                      <th className="w-[20%] p-1 border border-gray-300">
                        Test Type
                      </th>
                      <th className="w-[15%] p-1 border border-gray-300">
                        Test System
                      </th>
                      <th className="w-[10%] p-1 border border-gray-300">
                        Mock #
                      </th>
                      <th className="w-[15%] p-1 border border-gray-300">
                        MR Number
                      </th>
                      <th className="w-[15%] p-1 border border-gray-300">
                        MR Validation
                      </th>
                      <th className="w-[20%] p-1 border border-gray-300">
                        Expired Date
                      </th>
                      <th className="w-[6%] p-1 border border-gray-300">
                        ✏️
                      </th>
                    </tr>
                  </thead>

                  <tbody className="text-center bg-white">
                    {submittedItems.map((item, index) => (
                      <tr
                        key={`submitted-${index}`}
                        className="hover:bg-gray-50"
                      >
                        {item.isEditing ? (
                          <>
                            <td className="p-1 border border-gray-300">
                              <select
                                aria-label="Mock type"
                                className="w-full px-1 py-1 border rounded"
                                value={item.mockType || ""}
                                onChange={(e) =>
                                  updateSubmittedItem(
                                    index,
                                    "mockType",
                                    e.target.value
                                  )
                                }
                              >
                                <option value="">Select</option>
                                <option value="IELTS">IELTS</option>
                                <option value="GRE">GRE</option>
                                <option value="TOEFL">TOEFL</option>
                                <option value="Pearson PTE">
                                  Pearson PTE
                                </option>
                              </select>
                            </td>
                            <td className="p-1 border border-gray-300">
                              <select
                                aria-label="Test type"
                                className="w-full px-1 py-1 border rounded"
                                value={item.testType || ""}
                                onChange={(e) =>
                                  updateSubmittedItem(
                                    index,
                                    "testType",
                                    e.target.value
                                  )
                                }
                                disabled={!item.mockType}
                              >
                                <option value="">Select</option>
                                {item.mockType === "IELTS" ? (
                                  <>
                                    <option value="Paper-Based">
                                      Paper-Based
                                    </option>
                                    <option value="Computer-Based">
                                      Computer-Based
                                    </option>
                                  </>
                                ) : (
                                  <option value="Computer-Based">
                                    Computer-Based
                                  </option>
                                )}
                              </select>
                            </td>
                            <td className="p-1 border border-gray-300">
                              <select
                                aria-label="Test system"
                                className="w-full px-1 py-1 border rounded"
                                value={item.testSystem || ""}
                                onChange={(e) =>
                                  updateSubmittedItem(
                                    index,
                                    "testSystem",
                                    e.target.value
                                  )
                                }
                                disabled={!item.mockType}
                              >
                                <option value="">Select</option>
                                {mockSystemOptions[item.mockType]?.map(
                                  (system) => (
                                    <option key={system} value={system}>
                                      {system}
                                    </option>
                                  )
                                )}
                              </select>
                            </td>
                            <td className="p-1 border border-gray-300">
                              <input
                                aria-label="Mock name"
                                className="w-full px-1 py-1 border rounded"
                                value={item.mock}
                                onChange={(e) =>
                                  updateSubmittedItem(
                                    index,
                                    "mock",
                                    e.target.value
                                  )
                                }
                              />
                            </td>
                            <td className="p-1 border border-gray-300">
                              <input
                                aria-label="Transaction ID"
                                className="w-full px-1 py-1 border rounded bg-gray-100"
                                value={item.transactionId}
                                disabled
                              />
                            </td>
                            <td className="p-1 border border-gray-300">
                              <select
                                aria-label="MR validation duration"
                                className="w-full px-1 py-1 border rounded"
                                value={item.mrValidation || ""}
                                onChange={(e) =>
                                  updateSubmittedItem(
                                    index,
                                    "mrValidation",
                                    e.target.value
                                  )
                                }
                              >
                                <option value="">Select Duration</option>
                                <option value="7 Days">7 Days</option>
                                <option value="14 Days">14 Days</option>
                                <option value="1 Month">1 Month</option>
                                <option value="2 Months">2 Months</option>
                                <option value="3 Months">3 Months</option>
                                <option value="6 Months">6 Months</option>
                              </select>
                            </td>
                            <td className="p-1 border border-gray-300">
                              {item.mrValidationExpiry
                                ? new Date(
                                    item.mrValidationExpiry
                                  ).toLocaleDateString("en-US", {
                                    year: "numeric",
                                    month: "long",
                                    day: "2-digit",
                                  })
                                : "N/A"}
                            </td>
                            <td className="p-1 border border-gray-300">
                              <button
                                className="bg-green-600 text-white px-1 py-1 rounded"
                                onClick={() =>
                                  toggleEditSubmittedItem(index)
                                }
                              >
                                ✅
                              </button>
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="p-1 border border-gray-300">
                              {item.mockType}
                            </td>
                            <td className="p-1 border border-gray-300">
                              {item.testType}
                            </td>
                            <td className="p-1 border border-gray-300">
                              {item.testSystem}
                            </td>
                            <td className="p-1 border border-gray-300">
                              {item.mock}
                            </td>
                            <td className="p-1 border border-gray-300">
                              {item.transactionId}
                            </td>
                            <td className="p-1 border border-gray-300">
                              {item.mrValidation}
                            </td>
                            <td className="p-1 border border-gray-300">
                              {item.mrValidationExpiry
                                ? new Date(
                                    item.mrValidationExpiry
                                  ).toLocaleDateString("en-US", {
                                    year: "numeric",
                                    month: "long",
                                    day: "2-digit",
                                  })
                                : "N/A"}
                            </td>
                            <td className="p-1 border border-gray-300">
                              <button
                                className="bg-blue-600 text-white px-1 py-1 rounded"
                                onClick={() =>
                                  toggleEditSubmittedItem(index)
                                }
                              >
                                ✏️
                              </button>
                            </td>
                          </>
                        )}
                      </tr>
                    ))}

                    {items.map((item, index) => (
                      <tr key={`new-${index}`} className="hover:bg-gray-50">
                        <td className="p-1 border border-gray-300">
                          <select
                            aria-label="Mock type"
                            value={item.mockType}
                            onChange={(e) =>
                              updateItem(index, "mockType", e.target.value)
                            }
                            className="w-full px-1 py-1 border rounded"
                            required
                          >
                            <option value="">Select</option>
                            <option value="IELTS">IELTS</option>
                            <option value="GRE">GRE</option>
                            <option value="TOEFL">TOEFL</option>
                            <option value="Pearson PTE">Pearson PTE</option>
                          </select>
                        </td>
                        <td className="p-1 border border-gray-300">
                          <select
                            aria-label="Test type"
                            value={item.testType}
                            onChange={(e) =>
                              updateItem(index, "testType", e.target.value)
                            }
                            className="w-full px-2 py-1 border rounded"
                            disabled={!item.mockType}
                            required
                          >
                            <option value="">Select</option>
                            {item.mockType === "IELTS" ? (
                              <>
                                <option value="Paper-Based">
                                  Paper-Based
                                </option>
                                <option value="Computer-Based">
                                  Computer-Based
                                </option>
                              </>
                            ) : (
                              <option value="Computer-Based">
                                Computer-Based
                              </option>
                            )}
                          </select>
                        </td>
                        <td className="p-1 border border-gray-300">
                          <select
                            aria-label="Test system"
                            value={item.testSystem}
                            onChange={(e) =>
                              updateItem(index, "testSystem", e.target.value)
                            }
                            className="w-full px-1 py-1 border rounded"
                            disabled={!item.mockType}
                            required={item.mockType !== "IELTS"}
                          >
                            <option value="">Select</option>
                            {mockSystemOptions[item.mockType]?.map(
                              (system) => (
                                <option key={system} value={system}>
                                  {system}
                                </option>
                              )
                            )}
                          </select>
                        </td>
                        <td className="p-1 border border-gray-300">
                          <input
                            aria-label="Mock name"
                            type="text"
                            value={item.mock}
                            onChange={(e) =>
                              updateItem(index, "mock", e.target.value)
                            }
                            className="w-full px-1 py-1 border rounded"
                            required
                          />
                        </td>
                        <td className="p-1 border border-gray-300">
                          <input
                            aria-label="Transaction ID"
                            type="text"
                            value={item.transactionId}
                            onChange={(e) =>
                              updateItem(
                                index,
                                "transactionId",
                                e.target.value
                              )
                            }
                            className="w-full px-1 py-1 border rounded"
                            required
                          />
                        </td>
                        <td className="p-1 border border-gray-300">
                          <select
                            aria-label="MR validation duration"
                            value={item.mrValidation}
                            onChange={(e) =>
                              updateItem(
                                index,
                                "mrValidation",
                                e.target.value
                              )
                            }
                            className="w-full px-1 py-1 border rounded"
                            required
                          >
                            <option value="">Select Duration</option>
                            <option value="7 Days">7 Days</option>
                            <option value="14 Days">14 Days</option>
                            <option value="1 Month">1 Month</option>
                            <option value="2 Months">2 Months</option>
                            <option value="3 Months">3 Months</option>
                            <option value="6 Months">6 Months</option>
                          </select>
                        </td>
                        <td className="p-1 border border-gray-300">
                          {item.mrValidationExpiry
                            ? new Date(
                                item.mrValidationExpiry
                              ).toLocaleDateString("en-US", {
                                year: "numeric",
                                month: "long",
                                day: "2-digit",
                              })
                            : "N/A"}
                        </td>
                        <td className="p-1 border border-gray-300">
                          <button
                            onClick={() => removeItem(index)}
                            className="bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg shadow-sm hover:shadow-md transition-all duration-300 ease-in-out text-sm flex items-center justify-center"
                          >
                            ❌
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Actions */}
              <div className="flex justify-between items-center mt-8 flex-wrap gap-4">
                <div>
                  <button
                    onClick={addItem}
                    className="bg-[#00000f] text-white px-4 py-2 rounded-xl font-semibold shadow-sm hover:bg-[#face39] hover:text-[#00000f] hover:shadow-md hover:scale-105 transition-all duration-300 ease-in-out flex items-center gap-2"
                  >
                    ➕ Add More
                  </button>
                </div>

                <div className="ml-auto flex items-center gap-4 mr-4">
                  <button
                    onClick={saveAllData}
                    disabled={saving}
                    className="bg-green-600 text-white px-5 py-2 rounded-xl font-semibold shadow-sm hover:bg-green-700 hover:shadow-md hover:scale-105 transition-all duration-300 ease-in-out flex items-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:scale-100"
                  >
                    {saving ? "Saving…" : "✅ Save"}
                  </button>

                  <button
                    onClick={closeModal}
                    className="bg-red-600 text-white px-5 py-2 rounded-xl font-semibold shadow-sm hover:bg-red-700 hover:shadow-md hover:scale-105 transition-all duration-300 ease-in-out flex items-center gap-2"
                  >
                    ❌ Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default TableAdmin;
