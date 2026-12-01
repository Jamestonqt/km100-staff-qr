import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Download,
  Search,
  Filter,
  CheckCircle2,
  XCircle,
  LogIn,
  LogOut,
  Calendar,
  ChevronDown,
  X,
  Clock,
  History,
  FileSpreadsheet,
  AlertTriangle,
} from 'lucide-react';
import type { Employee, ScanLog } from '../types/database';
import {
  calculateAllWorkHours,
  formatMonthYearLabel,
  getAvailableMonths,
  getManilaWeekBounds,
} from '../utils/workHours';
import { getManilaDateString } from '../utils/presence';
import { getInitials } from '../utils/qr';
import { portalService } from '../lib/supabase';

interface LogsViewProps {
  logs: ScanLog[];
  employees?: Employee[];
  onLogRecorded?: () => void;
}

function filterLogsList(
  logs: ScanLog[],
  searchTerm: string,
  scanTypeFilter: string,
  statusFilter: string,
  dateFilter: string,
  specificDate: string
): ScanLog[] {
  const now = new Date();
  const todayStr = getManilaDateString(now);
  const [y, m, d] = todayStr.split('-').map(Number);
  const yesterdayStr = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  const { mondayDateStr, sundayDateStr } = getManilaWeekBounds(now);
  const currentMonthStr = todayStr.slice(0, 7);

  return logs.filter((log) => {
    // Search
    const matchSearch =
      log.employee_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      log.employee_code.toLowerCase().includes(searchTerm.toLowerCase());

    // Type
    const matchType = scanTypeFilter === 'ALL' || log.scan_type === scanTypeFilter;

    // Status
    const matchStatus =
      statusFilter === 'ALL'
        ? true
        : statusFilter === 'VALID'
        ? log.verification_status === 'VALID'
        : log.verification_status !== 'VALID';

    // Date (Asia/Manila)
    let matchDate = true;
    const logDate = new Date(log.scanned_at);
    if (isNaN(logDate.getTime())) {
      matchDate = false;
    } else {
      const logDateStr = getManilaDateString(logDate);
      if (specificDate) {
        matchDate = logDateStr === specificDate;
      } else if (dateFilter === 'TODAY') {
        matchDate = logDateStr === todayStr;
      } else if (dateFilter === 'YESTERDAY') {
        matchDate = logDateStr === yesterdayStr;
      } else if (dateFilter === 'THIS_WEEK') {
        matchDate = logDateStr >= mondayDateStr && logDateStr <= sundayDateStr;
      } else if (dateFilter === 'THIS_MONTH') {
        matchDate = logDateStr.startsWith(currentMonthStr);
      }
    }

    return matchSearch && matchType && matchStatus && matchDate;
  });
}

export const LogsView: React.FC<LogsViewProps> = ({ logs, employees = [], onLogRecorded }) => {
  // View Switcher: 'history' vs 'hours'
  const [activeView, setActiveView] = useState<'history' | 'hours'>('history');

  // Scan History Controls
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [scanTypeFilter, setScanTypeFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [dateFilter, setDateFilter] = useState<string>('TODAY');
  const [specificDate, setSpecificDate] = useState<string>('');
  const [isDateMenuOpen, setIsDateMenuOpen] = useState<boolean>(false);
  const dateMenuRef = useRef<HTMLDivElement>(null);

  // Work Hours Summary Controls
  const [hoursSearchTerm, setHoursSearchTerm] = useState<string>('');
  const [selectedMonth, setSelectedMonth] = useState<string>(() =>
    getManilaDateString().slice(0, 7)
  );
  const [selectedHoursDate, setSelectedHoursDate] = useState<string>('');
  const [isHoursMonthMenuOpen, setIsHoursMonthMenuOpen] = useState<boolean>(false);
  const hoursMonthMenuRef = useRef<HTMLDivElement>(null);
  const [isExportingExcel, setIsExportingExcel] = useState<boolean>(false);

  // Manual Logout Override Modal State
  const [manualLogoutTarget, setManualLogoutTarget] = useState<ScanLog | null>(null);
  const [manualLogoutTime, setManualLogoutTime] = useState<string>('17:00');
  const [manualLogoutError, setManualLogoutError] = useState<string | null>(null);
  const [isRecordingManualLogout, setIsRecordingManualLogout] = useState<boolean>(false);

  // Live timer: ticks every 30 seconds so active shift hours update smoothly in real time
  const [currentTime, setCurrentTime] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Close the date popover when clicking outside or pressing Escape
  useEffect(() => {
    if (!isDateMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (dateMenuRef.current && !dateMenuRef.current.contains(e.target as Node)) {
        setIsDateMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsDateMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isDateMenuOpen]);

  // Close the Work Hours Month & Date popover when clicking outside or pressing Escape
  useEffect(() => {
    if (!isHoursMonthMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (hoursMonthMenuRef.current && !hoursMonthMenuRef.current.contains(e.target as Node)) {
        setIsHoursMonthMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsHoursMonthMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isHoursMonthMenuOpen]);

  // Close Manual Logout modal on Escape
  useEffect(() => {
    if (!manualLogoutTarget) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setManualLogoutTarget(null);
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [manualLogoutTarget]);

  const formatSelectedDate = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString([], {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const dateLabel = specificDate
    ? formatSelectedDate(specificDate)
    : dateFilter === 'TODAY'
    ? 'Today'
    : dateFilter === 'YESTERDAY'
    ? 'Yesterday'
    : dateFilter === 'THIS_WEEK'
    ? 'This Week'
    : dateFilter === 'THIS_MONTH'
    ? 'This Month'
    : 'All Dates';

  // Identify unclosed past-day CHECK_IN logs ("Missing Logout")
  const unclosedPastCheckInIds = useMemo(() => {
    const todayStr = getManilaDateString(currentTime);
    const byEmployeeDay = new Map<string, ScanLog[]>();

    for (const log of logs) {
      if (log.verification_status !== 'VALID') continue;
      const d = new Date(log.scanned_at);
      if (isNaN(d.getTime())) continue;
      const dateStr = getManilaDateString(d);
      if (dateStr >= todayStr) continue;

      const key = `${log.employee_code.trim().toUpperCase()}|${dateStr}`;
      const list = byEmployeeDay.get(key) || [];
      list.push(log);
      byEmployeeDay.set(key, list);
    }

    const unclosed = new Set<string>();
    for (const dayLogs of byEmployeeDay.values()) {
      dayLogs.sort(
        (a, b) => new Date(a.scanned_at).getTime() - new Date(b.scanned_at).getTime()
      );
      const lastLog = dayLogs[dayLogs.length - 1];
      if (lastLog && lastLog.scan_type === 'CHECK_IN') {
        unclosed.add(lastLog.id);
      }
    }
    return unclosed;
  }, [logs, currentTime]);

  const openManualLogoutModal = (checkInLog: ScanLog) => {
    setManualLogoutTarget(checkInLog);
    setManualLogoutError(null);
    const checkInDate = new Date(checkInLog.scanned_at);
    const hhmm = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Manila',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(checkInDate);
    setManualLogoutTime(hhmm >= '17:00' ? '23:59' : '17:00');
  };

  const handleConfirmManualLogout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualLogoutTarget || !manualLogoutTime) return;

    const dateStr = getManilaDateString(new Date(manualLogoutTarget.scanned_at));
    const logoutIso = new Date(`${dateStr}T${manualLogoutTime}:00+08:00`).toISOString();

    if (new Date(logoutIso).getTime() <= new Date(manualLogoutTarget.scanned_at).getTime()) {
      setManualLogoutError('Logout time must be after the employee’s Time In.');
      return;
    }

    setIsRecordingManualLogout(true);
    setManualLogoutError(null);
    try {
      await portalService.recordScanLog({
        employee_id: manualLogoutTarget.employee_id ?? null,
        employee_code: manualLogoutTarget.employee_code,
        employee_name: manualLogoutTarget.employee_name,
        department: manualLogoutTarget.department ?? null,
        scan_type: 'CHECK_OUT',
        verification_status: 'VALID',
        gate_location: 'Admin Manual Override',
        scanned_at: logoutIso,
      });
      setManualLogoutTarget(null);
      onLogRecorded?.();
    } catch (err) {
      setManualLogoutError(
        err instanceof Error ? err.message : 'Failed to record manual logout.'
      );
    } finally {
      setIsRecordingManualLogout(false);
    }
  };

  // Filter logs for Scan History
  const filteredLogs = useMemo(
    () => filterLogsList(logs, searchTerm, scanTypeFilter, statusFilter, dateFilter, specificDate),
    [logs, searchTerm, scanTypeFilter, statusFilter, dateFilter, specificDate]
  );

  // Available Months for Work Hours
  const availableMonths = useMemo(() => getAvailableMonths(logs), [logs]);

  const currentManilaMonth = getManilaDateString(currentTime).slice(0, 7);
  const effectiveSelectedMonth = selectedHoursDate
    ? selectedHoursDate.slice(0, 7)
    : selectedMonth;
  const isViewingCurrentMonth = !selectedHoursDate && effectiveSelectedMonth === currentManilaMonth;

  // Selected Month Label
  const selectedMonthLabel = useMemo(
    () => formatMonthYearLabel(effectiveSelectedMonth),
    [effectiveSelectedMonth]
  );

  const dayColumnLabel = selectedHoursDate
    ? formatSelectedDate(selectedHoursDate)
    : isViewingCurrentMonth
    ? 'Today'
    : 'Day';

  const weekColumnLabel = selectedHoursDate
    ? 'Selected Week'
    : isViewingCurrentMonth
    ? 'This Week'
    : 'Week';

  // Computed Work Hours for all employees
  const allWorkHours = useMemo(
    () =>
      calculateAllWorkHours(
        employees,
        logs,
        effectiveSelectedMonth,
        currentTime,
        selectedHoursDate || undefined
      ),
    [employees, logs, effectiveSelectedMonth, currentTime, selectedHoursDate]
  );

  // Filtered Work Hours
  const filteredWorkHours = useMemo(() => {
    const term = hoursSearchTerm.trim().toLowerCase();
    if (!term) return allWorkHours;
    return allWorkHours.filter(
      (h) =>
        h.employeeName.toLowerCase().includes(term) ||
        h.employeeCode.toLowerCase().includes(term) ||
        h.department.toLowerCase().includes(term)
    );
  }, [allWorkHours, hoursSearchTerm]);

  // Export Work Hours to Excel
  const handleExportWorkHoursExcel = async () => {
    if (filteredWorkHours.length === 0) {
      alert('No work hours records to export.');
      return;
    }
    try {
      setIsExportingExcel(true);
      const { exportWorkHoursToExcel } = await import('../utils/exportExcel');
      await exportWorkHoursToExcel(
        filteredWorkHours,
        selectedMonthLabel,
        selectedHoursDate ? `${dayColumnLabel} Hours` : isViewingCurrentMonth ? "Today's Hours" : 'Day Hours',
        selectedHoursDate ? 'Selected Week Hours' : isViewingCurrentMonth ? "This Week's Hours" : 'Week Hours'
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to export work hours to Excel.');
    } finally {
      setIsExportingExcel(false);
    }
  };

  // Export Scan History to CSV
  const handleExportCSV = () => {
    if (filteredLogs.length === 0) {
      alert('No scan logs to export.');
      return;
    }

    const headers = [
      'Timestamp (ISO)',
      'Local Time',
      'Employee Code',
      'Full Name',
      'Department',
      'Scan Type',
      'Verification Status',
    ];

    const rows = filteredLogs.map((l) => [
      `"${l.scanned_at}"`,
      `"${new Date(l.scanned_at).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })}"`,
      `"${l.employee_code}"`,
      `"${l.employee_name.replace(/"/g, '""')}"`,
      `"${l.department || 'N/A'}"`,
      `"${l.scan_type === 'CHECK_IN' ? 'LOGIN' : 'LOGOUT'}"`,
      `"${l.verification_status}"`,
    ]);

    const csvContent =
      'data:text/csv;charset=utf-8,' +
      [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    const dateStr = new Date().toISOString().split('T')[0];
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `km100-scan-logs-${dateStr}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-5">
      {/* View Switcher Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl p-3 sm:px-5 sm:py-3.5 shadow-sm transition-colors">
        <div className="flex items-center space-x-2">
          <div className="p-2 rounded-xl bg-orange-500/10 text-orange-600 dark:text-orange-400">
            {activeView === 'history' ? (
              <History className="w-5 h-5" />
            ) : (
              <Clock className="w-5 h-5" />
            )}
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              {activeView === 'history' ? 'Attendance Scan History' : 'Employee Work Hours Tracking'}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {activeView === 'history'
                ? 'Chronological record of all employee QR attendance scans'
                : 'Automated Daily, Weekly, and Monthly worked hours in Asia/Manila (UTC+8)'}
            </p>
          </div>
        </div>

        {/* Segmented Control Switcher */}
        <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-[#0d0f12] border border-slate-200 dark:border-[#222730] rounded-xl self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setActiveView('history')}
            className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              activeView === 'history'
                ? 'bg-white dark:bg-[#222730] text-orange-600 dark:text-orange-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Scan History</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200 dark:bg-[#16191e] font-mono tabular-nums">
              {logs.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveView('hours')}
            className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              activeView === 'hours'
                ? 'bg-white dark:bg-[#222730] text-orange-600 dark:text-orange-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Work Hours Summary</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200 dark:bg-[#16191e] font-mono tabular-nums">
              {employees.length}
            </span>
          </button>
        </div>
      </div>

      {/* VIEW 1: SCAN HISTORY */}
      {activeView === 'history' && (
        <div className="space-y-4">
          {/* Controls & Export Bar */}
          <div className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl p-4 sm:p-5 shadow-sm transition-colors flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-4">
            {/* Search */}
            <div className="relative w-full md:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search logs by staff name or code..."
                aria-label="Search logs by staff name or employee code"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-orange-500 transition-colors"
              />
            </div>

            {/* Filters */}
            <div className="grid grid-cols-2 gap-2 w-full md:flex md:flex-wrap md:items-center md:gap-3 md:w-auto">
              {/* Date Filter with Calendar Picker */}
              <div ref={dateMenuRef} className="relative col-span-2 md:col-auto">
                <button
                  type="button"
                  onClick={() => setIsDateMenuOpen((open) => !open)}
                  aria-haspopup="dialog"
                  aria-expanded={isDateMenuOpen}
                  aria-label="Filter logs by date"
                  className={`flex w-full md:w-auto items-center justify-between md:justify-start space-x-2 bg-slate-50 border px-3 py-2.5 rounded-xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 ${
                    specificDate || dateFilter !== 'ALL'
                      ? 'border-orange-400 dark:border-orange-500/60'
                      : 'border-slate-300 dark:border-[#2a303c]'
                  }`}
                >
                  <Calendar className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-300 whitespace-nowrap flex-1 md:flex-none text-left">
                    {dateLabel}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 transition-transform shrink-0 ${
                      isDateMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {isDateMenuOpen && (
                  <div
                    role="dialog"
                    aria-label="Choose a date filter"
                    className="absolute left-0 right-0 z-30 mt-2 w-full md:left-auto md:right-0 md:w-60 rounded-xl border border-slate-200 dark:border-[#2a303c] bg-white dark:bg-[#16191e] shadow-lg p-2"
                  >
                    <div className="flex flex-col">
                      {[
                        { value: 'TODAY', label: 'Today' },
                        { value: 'YESTERDAY', label: 'Yesterday' },
                        { value: 'THIS_WEEK', label: 'This Week' },
                        { value: 'THIS_MONTH', label: 'This Month' },
                        { value: 'ALL', label: 'All Dates' },
                      ].map((opt) => {
                        const active = !specificDate && dateFilter === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              setSpecificDate('');
                              setDateFilter(opt.value);
                              setIsDateMenuOpen(false);
                            }}
                            className={`text-left px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                              active
                                ? 'bg-orange-600 text-white'
                                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#20252e]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-2 pt-2 border-t border-slate-200 dark:border-[#2a303c]">
                      <label className="block px-1 mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Pick a specific date
                      </label>
                      <input
                        type="date"
                        value={specificDate}
                        onChange={(e) => {
                          const value = e.target.value;
                          setSpecificDate(value);
                          if (value) {
                            setDateFilter('ALL');
                            setIsDateMenuOpen(false);
                          }
                        }}
                        aria-label="Select a specific date"
                        className="w-full bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-300 focus:outline-none focus:border-orange-500 scheme-light dark:scheme-dark cursor-pointer"
                      />
                      {specificDate && (
                        <button
                          type="button"
                          onClick={() => {
                            setSpecificDate('');
                            setDateFilter('ALL');
                            setIsDateMenuOpen(false);
                          }}
                          className="mt-2 w-full flex items-center justify-center space-x-1 px-2 py-1.5 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                          <span>Clear date</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Scan Type Filter */}
              <div className="flex items-center space-x-2 w-full md:w-auto bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] px-3 py-2.5 rounded-xl transition-colors">
                <Filter className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <select
                  value={scanTypeFilter}
                  onChange={(e) => setScanTypeFilter(e.target.value)}
                  aria-label="Filter by scan type"
                  className="w-full md:w-auto bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-300 focus:outline-none cursor-pointer"
                >
                  <option value="ALL" className="bg-white text-slate-900 dark:bg-[#16191e] dark:text-white">
                    All Types
                  </option>
                  <option value="CHECK_IN" className="bg-white text-emerald-600 dark:bg-[#16191e] dark:text-emerald-400">
                    Login
                  </option>
                  <option value="CHECK_OUT" className="bg-white text-blue-600 dark:bg-[#16191e] dark:text-blue-400">
                    Logout
                  </option>
                </select>
              </div>

              {/* Status Filter */}
              <div className="flex items-center space-x-2 w-full md:w-auto bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] px-3 py-2.5 rounded-xl transition-colors">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  aria-label="Filter by verification status"
                  className="w-full md:w-auto bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-300 focus:outline-none cursor-pointer"
                >
                  <option value="ALL" className="bg-white text-slate-900 dark:bg-[#16191e] dark:text-white">
                    All Status
                  </option>
                  <option value="VALID" className="bg-white text-emerald-600 dark:bg-[#16191e] dark:text-emerald-400">
                    Valid Only
                  </option>
                  <option value="DENIED" className="bg-white text-rose-600 dark:bg-[#16191e] dark:text-rose-400">
                    Denied / Flagged
                  </option>
                </select>
              </div>

              {/* Export CSV Button */}
              <button
                onClick={handleExportCSV}
                aria-label="Export filtered scan logs to CSV file"
                className="col-span-2 md:col-auto min-h-11 w-full md:w-auto flex items-center justify-center space-x-2 px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 active:bg-orange-700 text-white text-xs font-bold shadow-md transition-all md:ml-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          {/* Logs Table (tablet & desktop) */}
          <div className="hidden md:block bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl shadow-sm transition-colors overflow-hidden">
            <div className="overflow-x-auto max-h-160 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100/95 dark:bg-[#0d0f12]/95 backdrop-blur-md border-b border-slate-200 dark:border-[#222730] text-[11px] uppercase tracking-wider text-slate-700 dark:text-slate-300 font-bold transition-colors">
                  <tr>
                    <th className="py-3.5 px-5">Timestamp</th>
                    <th className="py-3.5 px-5">Staff Member</th>
                    <th className="py-3.5 px-5">Department</th>
                    <th className="py-3.5 px-5 text-center">Type</th>
                    <th className="py-3.5 px-5 text-right">Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#222730] transition-colors">
                  {filteredLogs.map((log) => {
                    const isValid = log.verification_status === 'VALID';
                    const isDuplicate = log.verification_status === 'DUPLICATE_SCAN';
                    const isMissingLogout = unclosedPastCheckInIds.has(log.id);
                    const isManual = log.gate_location?.toLowerCase().includes('manual');

                    return (
                      <tr key={log.id} className="hover:bg-slate-50/80 dark:hover:bg-[#1c2128] transition-colors">
                        <td className="py-3.5 px-5 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {new Date(log.scanned_at).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="py-3.5 px-5">
                          <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                            <span>{log.employee_name}</span>
                            {isManual && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700/50">
                                Manual
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-orange-600 dark:text-orange-400 font-semibold">
                            {log.employee_code}
                          </div>
                        </td>
                        <td className="py-3.5 px-5 text-slate-600 dark:text-slate-300">
                          {log.department || 'N/A'}
                        </td>
                        <td className="py-3.5 px-5 text-center">
                          <span
                            className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold border tracking-wider ${
                              log.scan_type === 'CHECK_IN'
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/70 dark:border-emerald-500/40 dark:text-emerald-300'
                                : 'bg-blue-50 border-blue-300 text-blue-800 dark:bg-blue-950/70 dark:border-blue-500/40 dark:text-blue-300'
                            }`}
                          >
                            {log.scan_type === 'CHECK_IN' ? (
                              <LogIn className="w-3 h-3 mr-1" />
                            ) : (
                              <LogOut className="w-3 h-3 mr-1" />
                            )}
                            {log.scan_type === 'CHECK_IN' ? 'LOGIN' : 'LOGOUT'}
                          </span>
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <div className="inline-flex items-center justify-end gap-2 flex-wrap">
                            {isMissingLogout ? (
                              <>
                                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold border bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/80 dark:border-amber-500/40 dark:text-amber-300">
                                  <AlertTriangle className="w-3 h-3 mr-1 text-amber-600 dark:text-amber-400" />
                                  Missing Logout
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openManualLogoutModal(log)}
                                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                                >
                                  Record Logout
                                </button>
                              </>
                            ) : (
                              <span
                                className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                                  isValid
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/80 dark:border-emerald-500/40 dark:text-emerald-300'
                                    : isDuplicate
                                    ? 'bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/80 dark:border-amber-500/40 dark:text-amber-300'
                                    : 'bg-rose-50 border-rose-300 text-rose-800 dark:bg-rose-950/80 dark:border-rose-500/40 dark:text-rose-300'
                                }`}
                              >
                                {isValid ? (
                                  <CheckCircle2 className="w-3 h-3 mr-1 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <XCircle className="w-3 h-3 mr-1 text-rose-600 dark:text-rose-400" />
                                )}
                                {log.verification_status}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {filteredLogs.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-3">
                <p>
                  {!specificDate && dateFilter === 'TODAY'
                    ? 'No attendance logs recorded yet today.'
                    : 'No scan logs found matching your filters.'}
                </p>
                {!specificDate && dateFilter === 'TODAY' && (
                  <button
                    type="button"
                    onClick={() => setDateFilter('ALL')}
                    className="inline-flex items-center px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-[#222730] dark:hover:bg-[#2c3342] border border-slate-200 dark:border-[#323946] text-xs font-bold text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
                  >
                    View All Dates
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Logs Card List (mobile only) */}
          <div className="md:hidden space-y-2.5">
            {filteredLogs.map((log) => {
              const isValid = log.verification_status === 'VALID';
              const isDuplicate = log.verification_status === 'DUPLICATE_SCAN';
              const isMissingLogout = unclosedPastCheckInIds.has(log.id);
              const isManual = log.gate_location?.toLowerCase().includes('manual');

              return (
                <div
                  key={log.id}
                  className="bg-white border border-slate-200/80 dark:bg-[#16191e] dark:border-[#222730] rounded-xl p-3 shadow-xs transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-xs text-slate-900 dark:text-white flex items-center gap-1.5">
                        <span>{log.employee_name}</span>
                        {isManual && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700/50">
                            Manual
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[10px] text-orange-600 dark:text-orange-400 font-semibold">
                        {log.employee_code}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums text-[10px] text-slate-500 dark:text-slate-400 shrink-0">
                      {new Date(log.scanned_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border tracking-wider ${
                        log.scan_type === 'CHECK_IN'
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-700 dark:bg-emerald-950/70 dark:border-emerald-500/40 dark:text-emerald-300'
                          : 'bg-blue-50 border-blue-300 text-blue-700 dark:bg-blue-950/70 dark:border-blue-500/40 dark:text-blue-300'
                      }`}
                    >
                      {log.scan_type === 'CHECK_IN' ? (
                        <LogIn className="w-2.5 h-2.5 mr-1" />
                      ) : (
                        <LogOut className="w-2.5 h-2.5 mr-1" />
                      )}
                      {log.scan_type === 'CHECK_IN' ? 'LOGIN' : 'LOGOUT'}
                    </span>
                    {isMissingLogout ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/80 dark:border-amber-500/40 dark:text-amber-300">
                        <AlertTriangle className="w-3 h-3 mr-1 text-amber-600 dark:text-amber-400" />
                        Missing Logout
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          isValid
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/80 dark:border-emerald-500/40 dark:text-emerald-300'
                            : isDuplicate
                            ? 'bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/80 dark:border-amber-500/40 dark:text-amber-300'
                            : 'bg-rose-50 border-rose-300 text-rose-800 dark:bg-rose-950/80 dark:border-rose-500/40 dark:text-rose-300'
                        }`}
                      >
                        {isValid ? (
                          <CheckCircle2 className="w-3 h-3 mr-1 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <XCircle className="w-3 h-3 mr-1 text-rose-600 dark:text-rose-400" />
                        )}
                        {log.verification_status}
                      </span>
                    )}
                    <span className="ml-auto text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[45%]">
                      {log.department || 'N/A'}
                    </span>
                  </div>
                  {isMissingLogout && (
                    <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-[#222730]">
                      <button
                        type="button"
                        onClick={() => openManualLogoutModal(log)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Record Logout</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {filteredLogs.length === 0 && (
              <div className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-xl p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-3">
                <p>
                  {!specificDate && dateFilter === 'TODAY'
                    ? 'No attendance logs recorded yet today.'
                    : 'No scan logs found matching your filters.'}
                </p>
                {!specificDate && dateFilter === 'TODAY' && (
                  <button
                    type="button"
                    onClick={() => setDateFilter('ALL')}
                    className="inline-flex items-center px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-[#222730] dark:hover:bg-[#2c3342] border border-slate-200 dark:border-[#323946] text-xs font-bold text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
                  >
                    View All Dates
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* VIEW 2: WORK HOURS SUMMARY */}
      {activeView === 'hours' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl p-4 sm:p-5 shadow-sm transition-colors flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-4">
            {/* Search Input */}
            <div className="relative w-full md:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search staff name, code, or department..."
                aria-label="Search employee hours"
                value={hoursSearchTerm}
                onChange={(e) => setHoursSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-orange-500 transition-colors"
              />
            </div>

            {/* Right side controls: Month & Date Picker + Export Button */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full md:w-auto">
              {/* Interactive Month & Date Picker Popover */}
              <div ref={hoursMonthMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setIsHoursMonthMenuOpen((open) => !open)}
                  aria-haspopup="dialog"
                  aria-expanded={isHoursMonthMenuOpen}
                  aria-label="Choose month or specific date for work hours summary"
                  className="w-full sm:w-auto min-h-10.5 flex items-center justify-between space-x-2 bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] hover:border-slate-400 dark:hover:border-[#3b4354] px-3 py-2 rounded-xl transition-colors cursor-pointer"
                >
                  <div className="flex items-center space-x-2">
                    <Calendar className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider hidden sm:inline">
                      {selectedHoursDate ? 'Date:' : 'Month:'}
                    </span>
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      {selectedHoursDate ? formatSelectedDate(selectedHoursDate) : selectedMonthLabel}
                    </span>
                  </div>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-500 dark:text-slate-400 transition-transform ${
                      isHoursMonthMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {isHoursMonthMenuOpen && (
                  <div
                    role="dialog"
                    aria-label="Choose month and date"
                    className="absolute left-0 right-0 sm:left-auto sm:right-0 mt-2 w-full sm:w-72 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#2a303c] rounded-2xl shadow-xl p-3 z-30"
                  >
                    <div className="space-y-1">
                      <div className="px-1 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Select Month
                      </div>
                      <div className="max-h-40 overflow-y-auto space-y-1">
                        {availableMonths.map((m) => {
                          const isSelected = !selectedHoursDate && effectiveSelectedMonth === m.value;
                          return (
                            <button
                              key={m.value}
                              type="button"
                              onClick={() => {
                                setSelectedMonth(m.value);
                                setSelectedHoursDate('');
                                setIsHoursMonthMenuOpen(false);
                              }}
                              className={`w-full text-left px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-400'
                                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#222730]'
                              }`}
                            >
                              {m.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="pt-2">
                        <label
                          htmlFor="hours-month-input"
                          className="block px-1 mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                        >
                          Or pick any month
                        </label>
                        <input
                          id="hours-month-input"
                          type="month"
                          value={effectiveSelectedMonth}
                          onChange={(e) => {
                            const value = e.target.value;
                            if (value) {
                              setSelectedMonth(value);
                              setSelectedHoursDate('');
                              setIsHoursMonthMenuOpen(false);
                            }
                          }}
                          aria-label="Pick any month and year"
                          className="w-full bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-300 focus:outline-none focus:border-orange-500 [color-scheme:light] dark:[color-scheme:dark] cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="mt-2.5 pt-2.5 border-t border-slate-200 dark:border-[#2a303c]">
                      <label
                        htmlFor="hours-specific-date-input"
                        className="block px-1 mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                      >
                        Pick a specific date
                      </label>
                      <input
                        id="hours-specific-date-input"
                        type="date"
                        value={selectedHoursDate}
                        onChange={(e) => {
                          const value = e.target.value;
                          setSelectedHoursDate(value);
                          if (value) {
                            setSelectedMonth(value.slice(0, 7));
                            setIsHoursMonthMenuOpen(false);
                          }
                        }}
                        aria-label="Select a specific date for work hours"
                        className="w-full bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#2a303c] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-300 focus:outline-none focus:border-orange-500 [color-scheme:light] dark:[color-scheme:dark] cursor-pointer"
                      />
                      {selectedHoursDate && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedHoursDate('');
                            setIsHoursMonthMenuOpen(false);
                          }}
                          className="mt-2 w-full flex items-center justify-center space-x-1 px-2 py-1.5 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                          <span>Clear date (show full month)</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Export Hours (.xlsx) Button */}
              <button
                type="button"
                onClick={handleExportWorkHoursExcel}
                disabled={isExportingExcel || filteredWorkHours.length === 0}
                aria-label="Export work hours summary to Excel spreadsheet"
                className="min-h-10.5 flex items-center justify-center space-x-2 px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 active:bg-orange-700 disabled:opacity-50 text-white text-xs font-bold shadow-md transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>{isExportingExcel ? 'Exporting...' : 'Export Hours (.xlsx)'}</span>
              </button>
            </div>
          </div>

          {/* Work Hours Table (Desktop & Tablet) */}
          <div className="hidden md:block bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl shadow-sm transition-colors overflow-hidden">
            <div className="overflow-x-auto max-h-160 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100/95 dark:bg-[#0d0f12]/95 backdrop-blur-md border-b border-slate-200 dark:border-[#222730] text-[11px] uppercase tracking-wider text-slate-700 dark:text-slate-300 font-bold transition-colors">
                  <tr>
                    <th className="py-3.5 px-5">Staff Member</th>
                    <th className="py-3.5 px-5">Department</th>
                    <th className="py-3.5 px-5 text-center">Status</th>
                    <th className="py-3.5 px-5 text-center">{dayColumnLabel}</th>
                    <th className="py-3.5 px-5 text-center">{weekColumnLabel}</th>
                    <th className="py-3.5 px-5 text-center">{selectedMonthLabel}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#222730] transition-colors">
                  {filteredWorkHours.map((item) => (
                    <tr
                      key={item.employeeId}
                      className="hover:bg-slate-50/80 dark:hover:bg-[#1c2128] transition-colors"
                    >
                      {/* Staff Member */}
                      <td className="py-3.5 px-5">
                        <div className="flex items-center space-x-3">
                          <div className="w-8 h-8 rounded-full overflow-hidden bg-slate-200 dark:bg-[#222730] flex items-center justify-center shrink-0 border border-slate-300 dark:border-[#323946]">
                            {item.photoUrl ? (
                              <img
                                src={item.photoUrl}
                                alt={item.employeeName}
                                width={32}
                                height={32}
                                loading="lazy"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                                {getInitials(item.employeeName)}
                              </span>
                            )}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900 dark:text-white">
                              {item.employeeName}
                            </div>
                            <div className="font-mono text-[11px] text-orange-600 dark:text-orange-400 font-semibold">
                              {item.employeeCode}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Department */}
                      <td className="py-3.5 px-5 text-slate-600 dark:text-slate-300">
                        {item.department}
                      </td>

                      {/* Presence Status */}
                      <td className="py-3.5 px-5 text-center">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold border tracking-wider ${
                            item.isOnSite
                              ? 'bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/70 dark:border-emerald-500/40 dark:text-emerald-300'
                              : 'bg-slate-100 border-slate-300 text-slate-600 dark:bg-[#16191e] dark:border-[#2e3542] dark:text-slate-400'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                              item.isOnSite
                                ? 'bg-emerald-500 animate-pulse'
                                : 'bg-slate-400 dark:bg-slate-500'
                            }`}
                          />
                          {item.isOnSite ? 'On-Site' : 'Off-Site'}
                        </span>
                      </td>

                      {/* Today Hours */}
                      <td className="py-3.5 px-5 text-center">
                        <div className="flex flex-col items-center justify-center">
                          <div className="inline-flex items-center space-x-1.5">
                            <span className="font-mono tabular-nums text-xs font-bold text-slate-900 dark:text-white">
                              {item.todayFormatted}
                            </span>
                            {item.hasActiveSessionToday && (
                              <span
                                className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"
                                title="Active shift session running"
                              />
                            )}
                          </div>
                          {item.firstCheckInToday && (
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-medium">
                              In: {item.firstCheckInToday}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* This Week Hours */}
                      <td className="py-3.5 px-5 text-center">
                        <span className="font-mono tabular-nums text-xs font-bold text-slate-900 dark:text-white">
                          {item.weekFormatted}
                        </span>
                      </td>

                      {/* This Month Hours */}
                      <td className="py-3.5 px-5 text-center">
                        <span className="font-mono tabular-nums text-xs font-bold text-orange-600 dark:text-orange-400 bg-orange-500/10 px-2 py-0.5 rounded-md">
                          {item.monthFormatted}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {filteredWorkHours.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No staff work hours found matching your search.
              </div>
            )}
          </div>

          {/* Work Hours Cards (Mobile Only) */}
          <div className="md:hidden space-y-2.5">
            {filteredWorkHours.map((item) => (
              <div
                key={item.employeeId}
                className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-xl p-3.5 shadow-xs transition-colors"
              >
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-[#222730]">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-8 h-8 rounded-full overflow-hidden bg-slate-200 dark:bg-[#222730] flex items-center justify-center shrink-0 border border-slate-300 dark:border-[#323946]">
                      {item.photoUrl ? (
                        <img
                          src={item.photoUrl}
                          alt={item.employeeName}
                          width={32}
                          height={32}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300">
                          {getInitials(item.employeeName)}
                        </span>
                      )}
                    </div>
                    <div>
                      <div className="font-bold text-xs text-slate-900 dark:text-white">
                        {item.employeeName}
                      </div>
                      <div className="font-mono text-[10px] text-orange-600 dark:text-orange-400 font-semibold">
                        {item.employeeCode}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border tracking-wider shrink-0 ${
                      item.isOnSite
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/70 dark:border-emerald-500/40 dark:text-emerald-300'
                        : 'bg-slate-100 border-slate-300 text-slate-600 dark:bg-[#16191e] dark:border-[#2e3542] dark:text-slate-400'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full mr-1 ${
                        item.isOnSite ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                      }`}
                    />
                    {item.isOnSite ? 'On-Site' : 'Off-Site'}
                  </span>
                </div>

                <div className="pt-2.5">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mb-2 truncate">
                    {item.department}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 text-center">
                    <div className="bg-slate-50 dark:bg-[#0d0f12] border border-slate-200 dark:border-[#222730] rounded-lg p-2">
                      <div className="text-[9px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center justify-center gap-1">
                        <span>{dayColumnLabel}</span>
                        {item.hasActiveSessionToday && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        )}
                      </div>
                      <div className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
                        {item.todayFormatted}
                      </div>
                      {item.firstCheckInToday && (
                        <div className="text-[9px] text-slate-500 dark:text-slate-400 font-medium">
                          In: {item.firstCheckInToday}
                        </div>
                      )}
                    </div>

                    <div className="bg-slate-50 dark:bg-[#0d0f12] border border-slate-200 dark:border-[#222730] rounded-lg p-2">
                      <div className="text-[9px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                        {selectedHoursDate ? 'Week' : isViewingCurrentMonth ? 'Week' : 'Week'}
                      </div>
                      <div className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
                        {item.weekFormatted}
                      </div>
                    </div>

                    <div className="bg-orange-500/10 border border-orange-500/20 rounded-lg p-2">
                      <div className="text-[9px] font-bold text-orange-700 dark:text-orange-400 uppercase tracking-wider">
                        Month
                      </div>
                      <div className="text-xs font-mono font-bold tabular-nums text-orange-600 dark:text-orange-400 mt-0.5">
                        {item.monthFormatted}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ))}

            {filteredWorkHours.length === 0 && (
              <div className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-xl p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No staff work hours found matching your search.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Manual Logout Override Modal */}
      {manualLogoutTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-logout-title"
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-[#0d0f12]/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200/80 dark:bg-[#16191e] dark:border-[#222730] rounded-3xl p-5 sm:p-6 max-w-md w-[95vw] sm:w-full max-h-[92vh] overflow-y-auto shadow-2xl relative transition-colors">
            <button
              type="button"
              onClick={() => setManualLogoutTarget(null)}
              aria-label="Close manual logout dialog"
              className="absolute right-4 top-4 min-h-[44px] min-w-[44px] p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 dark:bg-[#222730] dark:hover:bg-[#2e3542] dark:text-slate-400 dark:hover:text-white flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-2.5 mb-4">
              <div className="w-9 h-9 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
                <LogOut className="w-4 h-4" />
              </div>
              <div>
                <h3 id="manual-logout-title" className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-wider">
                  Record Manual Logout
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Close unlogged past shift (Asia/Manila)
                </p>
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-[#0d0f12] border border-slate-200/80 dark:border-[#222730] rounded-2xl p-3.5 mb-4 space-y-1">
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                {manualLogoutTarget.employee_name}{' '}
                <span className="font-mono text-orange-600 dark:text-orange-400">
                  ({manualLogoutTarget.employee_code})
                </span>
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                Time In:{' '}
                {new Date(manualLogoutTarget.scanned_at).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </div>
            </div>

            <form onSubmit={handleConfirmManualLogout} className="space-y-4">
              <div>
                <label
                  htmlFor="manual-logout-time"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Logout Time (Asia/Manila)
                </label>
                <input
                  id="manual-logout-time"
                  type="time"
                  required
                  value={manualLogoutTime}
                  onChange={(e) => {
                    setManualLogoutTime(e.target.value);
                    if (manualLogoutError) setManualLogoutError(null);
                  }}
                  className="w-full min-h-[44px] px-3 py-2 bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#222730] rounded-xl text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 [color-scheme:light] dark:[color-scheme:dark]"
                />
              </div>

              {manualLogoutError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 dark:bg-rose-950/50 dark:border-rose-800/60 text-xs font-medium text-rose-700 dark:text-rose-300">
                  {manualLogoutError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setManualLogoutTarget(null)}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-[#222730] dark:hover:bg-[#2c3342] text-xs font-semibold dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRecordingManualLogout}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-xs font-black text-white shadow-md cursor-pointer flex items-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{isRecordingManualLogout ? 'Saving...' : 'Confirm Logout'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
