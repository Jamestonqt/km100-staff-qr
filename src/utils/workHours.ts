import type { Employee, ScanLog } from '../types/database';
import { getManilaDateString, getOnSiteEmployeeCodes } from './presence';

export interface EmployeeWorkHours {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  photoUrl?: string | null;
  todayMinutes: number;
  weekMinutes: number;
  monthMinutes: number;
  todayFormatted: string;
  weekFormatted: string;
  monthFormatted: string;
  isOnSite: boolean;
  hasActiveSessionToday: boolean;
  firstCheckInToday?: string | null;
  latestScanToday?: string | null;
}

export interface DayWorkSession {
  dateStr: string; // YYYY-MM-DD
  minutes: number;
  hasActiveSession: boolean;
  firstCheckInTime?: string | null;
  latestScanTime?: string | null;
}

/**
 * Format minutes into strictly "Xh Ym" (e.g. "8h 30m", "0h 00m")
 * Never displays decimal hours.
 */
export function formatWorkHours(totalMinutes: number): string {
  const safe = Math.max(0, Math.floor(totalMinutes || 0));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

/**
 * Format an ISO timestamp string into a friendly Asia/Manila 12-hour clock (e.g. "8:52 AM")
 */
export function formatManilaTime(isoString?: string | null): string | null {
  if (!isoString) return null;
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return null;
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return null;
  }
}

/**
 * Get the Monday and Sunday date bounds (YYYY-MM-DD strings) for the week
 * containing the given YYYY-MM-DD date string.
 */
export function getManilaWeekBoundsForDateStr(dateStr: string): {
  mondayDateStr: string;
  sundayDateStr: string;
} {
  const [year, month, day] = dateStr.split('-').map(Number);

  // Represent the Manila calendar day in UTC for day-of-week math
  const localDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  const dayOfWeek = localDate.getUTCDay(); // 0 is Sun, 1 is Mon, ..., 6 is Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const monday = new Date(localDate);
  monday.setUTCDate(localDate.getUTCDate() + diffToMonday);

  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  return {
    mondayDateStr: monday.toISOString().slice(0, 10),
    sundayDateStr: sunday.toISOString().slice(0, 10),
  };
}

/**
 * Get the Monday and Sunday date bounds (YYYY-MM-DD strings) for the week
 * containing the reference date in Asia/Manila (UTC+8).
 * Week starts on Monday 00:00 and ends on Sunday 23:59.
 */
export function getManilaWeekBounds(referenceDate: Date = new Date()): {
  mondayDateStr: string;
  sundayDateStr: string;
} {
  return getManilaWeekBoundsForDateStr(getManilaDateString(referenceDate));
}

/**
 * Calculate worked minutes for a single employee grouped by Manila calendar day.
 */
export function calculateDailySessionsForEmployee(
  logs: ScanLog[],
  now: Date = new Date()
): Map<string, DayWorkSession> {
  const todayStr = getManilaDateString(now);
  const validLogs = logs.filter((log) => log.verification_status === 'VALID');

  // Group logs by Manila date
  const logsByDate = new Map<string, ScanLog[]>();
  for (const log of validLogs) {
    const d = new Date(log.scanned_at);
    if (isNaN(d.getTime())) continue;
    const dateStr = getManilaDateString(d);
    const list = logsByDate.get(dateStr) || [];
    list.push(log);
    logsByDate.set(dateStr, list);
  }

  const sessions = new Map<string, DayWorkSession>();

  for (const [dateStr, dayLogs] of logsByDate.entries()) {
    // Sort chronologically ascending
    dayLogs.sort(
      (a, b) => new Date(a.scanned_at).getTime() - new Date(b.scanned_at).getTime()
    );

    let totalMinutes = 0;
    let openCheckIn: ScanLog | null = null;
    let hasActiveSession = false;
    let firstCheckInLog: ScanLog | null = null;
    let latestScanLog: ScanLog | null = null;
    const isToday = dateStr === todayStr;

    for (const log of dayLogs) {
      latestScanLog = log;
      if (log.scan_type === 'CHECK_IN') {
        if (!firstCheckInLog) {
          firstCheckInLog = log;
        }
        // If there is already an open check-in, keep the first one
        if (!openCheckIn) {
          openCheckIn = log;
        }
      } else if (log.scan_type === 'CHECK_OUT') {
        if (openCheckIn) {
          const inTime = new Date(openCheckIn.scanned_at).getTime();
          const outTime = new Date(log.scanned_at).getTime();
          if (outTime > inTime) {
            totalMinutes += Math.floor((outTime - inTime) / 60000);
          }
          openCheckIn = null;
        }
        // Orphan CHECK_OUT without prior CHECK_IN is gracefully ignored
      }
    }

    // Active session handling for today
    if (openCheckIn && isToday) {
      const inTime = new Date(openCheckIn.scanned_at).getTime();
      const nowTime = now.getTime();
      if (nowTime > inTime) {
        totalMinutes += Math.floor((nowTime - inTime) / 60000);
      }
      hasActiveSession = true;
    }

    sessions.set(dateStr, {
      dateStr,
      minutes: Math.max(0, totalMinutes),
      hasActiveSession,
      firstCheckInTime: firstCheckInLog ? formatManilaTime(firstCheckInLog.scanned_at) : null,
      latestScanTime: latestScanLog ? formatManilaTime(latestScanLog.scanned_at) : null,
    });
  }

  return sessions;
}

/**
 * Calculate Today (or Selected Date), Week, and Selected Month work hours for a single employee.
 * When viewing a past/other month without a specific date selected, Day & Week show "—"
 * so current month's Today/This Week hours never leak into another month's summary.
 */
export function calculateEmployeeWorkHours(
  employee: Employee,
  logs: ScanLog[],
  selectedMonth: string, // YYYY-MM
  now: Date = new Date(),
  cachedOnSiteCodes?: Set<string>,
  selectedDate?: string // optional YYYY-MM-DD
): EmployeeWorkHours {
  const todayStr = getManilaDateString(now);
  const currentMonthStr = todayStr.slice(0, 7);
  const effectiveMonth = selectedDate ? selectedDate.slice(0, 7) : selectedMonth;
  const isViewingCurrentMonth = !selectedDate && effectiveMonth === currentMonthStr;
  const targetDateStr = selectedDate || (isViewingCurrentMonth ? todayStr : null);
  const weekBounds = targetDateStr ? getManilaWeekBoundsForDateStr(targetDateStr) : null;

  // Filter logs for this employee by id or code
  const empCode = employee.employee_code.trim().toUpperCase();
  const empId = employee.id;
  const empLogs = logs.filter(
    (l) =>
      (empId && l.employee_id === empId) ||
      l.employee_code.trim().toUpperCase() === empCode
  );

  const dailySessions = calculateDailySessionsForEmployee(empLogs, now);

  let todayMinutes = 0;
  let weekMinutes = 0;
  let monthMinutes = 0;
  let hasActiveSessionToday = false;

  for (const [dateStr, session] of dailySessions.entries()) {
    // Target Day (Today or chosen specific date)
    if (targetDateStr && dateStr === targetDateStr) {
      todayMinutes += session.minutes;
      if (session.hasActiveSession && targetDateStr === todayStr) {
        hasActiveSessionToday = true;
      }
    }

    // Target Week (Monday to Sunday)
    if (weekBounds && dateStr >= weekBounds.mondayDateStr && dateStr <= weekBounds.sundayDateStr) {
      weekMinutes += session.minutes;
    }

    // Selected Month (YYYY-MM)
    if (dateStr.startsWith(effectiveMonth)) {
      monthMinutes += session.minutes;
    }
  }

  const targetDaySession = targetDateStr ? dailySessions.get(targetDateStr) : undefined;

  // Derive presence directly from live scan records, never from the static DB column
  const onSiteCodes = cachedOnSiteCodes || getOnSiteEmployeeCodes(logs);
  const isOnSite = hasActiveSessionToday || onSiteCodes.has(empCode);

  return {
    employeeId: employee.id,
    employeeCode: employee.employee_code,
    employeeName: employee.full_name,
    department: employee.department,
    photoUrl: employee.photo_url,
    todayMinutes,
    weekMinutes,
    monthMinutes,
    todayFormatted: targetDateStr ? formatWorkHours(todayMinutes) : '—',
    weekFormatted: weekBounds ? formatWorkHours(weekMinutes) : '—',
    monthFormatted: formatWorkHours(monthMinutes),
    isOnSite,
    hasActiveSessionToday,
    firstCheckInToday: targetDaySession?.firstCheckInTime || null,
    latestScanToday: targetDaySession?.latestScanTime || null,
  };
}

/**
 * Calculate work hours for all employees.
 */
export function calculateAllWorkHours(
  employees: Employee[],
  logs: ScanLog[],
  selectedMonth: string, // YYYY-MM
  now: Date = new Date(),
  selectedDate?: string // optional YYYY-MM-DD
): EmployeeWorkHours[] {
  const onSiteCodes = getOnSiteEmployeeCodes(logs);
  return employees.map((emp) =>
    calculateEmployeeWorkHours(emp, logs, selectedMonth, now, onSiteCodes, selectedDate)
  );
}

/**
 * Format a YYYY-MM string as "Month YYYY" (e.g., "November 2026").
 */
export function formatMonthYearLabel(ym: string): string {
  const parts = ym.split('-').map(Number);
  if (parts.length !== 2 || isNaN(parts[0]) || isNaN(parts[1])) return ym;
  const [year, month] = parts;
  const date = new Date(Date.UTC(year, month - 1, 1));
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/**
 * Extract available distinct months from attendance logs and ensure current Manila month is included.
 */
export function getAvailableMonths(
  logs: ScanLog[],
  now: Date = new Date()
): Array<{ value: string; label: string }> {
  const monthsSet = new Set<string>();
  const currentMonth = getManilaDateString(now).slice(0, 7); // YYYY-MM
  monthsSet.add(currentMonth);

  for (const log of logs) {
    if (log.verification_status !== 'VALID') continue;
    const d = new Date(log.scanned_at);
    if (isNaN(d.getTime())) continue;
    const ym = getManilaDateString(d).slice(0, 7);
    monthsSet.add(ym);
  }

  const sortedMonths = Array.from(monthsSet).sort().reverse();

  return sortedMonths.map((ym) => {
    const [year, month] = ym.split('-').map(Number);
    // Create Date for formatting month name
    const date = new Date(Date.UTC(year, month - 1, 1));
    const label = new Intl.DateTimeFormat('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
    return { value: ym, label };
  });
}
