import { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
import { Navbar, type ActiveTab } from './components/Navbar';
import { KPISummaryBar } from './components/KPISummaryBar';
import { ScannerView } from './components/ScannerView';
import { LoginView } from './components/LoginView';

const GeneratorView = lazy(() =>
  import('./components/GeneratorView').then((m) => ({ default: m.GeneratorView }))
);
const DirectoryView = lazy(() =>
  import('./components/DirectoryView').then((m) => ({ default: m.DirectoryView }))
);
const LogsView = lazy(() =>
  import('./components/LogsView').then((m) => ({ default: m.LogsView }))
);
const SetupModal = lazy(() =>
  import('./components/SetupModal').then((m) => ({ default: m.SetupModal }))
);
import type { Employee, ScanLog } from './types/database';
import {
  portalService,
  isSupabaseConfigured,
  supabase,
  authService,
  type Session,
} from './lib/supabase';
import { soundManager } from './utils/audio';
import { getInitialTheme, applyTheme, type Theme } from './utils/theme';
import { getCurrentlyOnSiteCount, getManilaDateString } from './utils/presence';
import { Loader2 } from 'lucide-react';

function computeAttendanceSummary(logs: ScanLog[]) {
  const todayStr = getManilaDateString();
  let checkIns = 0;
  let checkOuts = 0;
  for (const log of logs) {
    if (log.verification_status !== 'VALID') continue;
    const d = new Date(log.scanned_at);
    if (isNaN(d.getTime()) || getManilaDateString(d) !== todayStr) continue;
    if (log.scan_type === 'CHECK_IN') checkIns++;
    if (log.scan_type === 'CHECK_OUT') checkOuts++;
  }
  return { admissionsToday: checkIns, departuresToday: checkOuts };
}

const VALID_TABS: readonly ActiveTab[] = ['scanner', 'generator', 'directory', 'logs'];
const ACTIVE_TAB_KEY = 'km100_active_tab';

function isValidTab(value: string | null): value is ActiveTab {
  return value !== null && (VALID_TABS as readonly string[]).includes(value);
}

function getInitialActiveTab(): ActiveTab {
  try {
    const hashTab = window.location.hash.replace('#', '');
    if (isValidTab(hashTab)) return hashTab;
    const saved = localStorage.getItem(ACTIVE_TAB_KEY);
    if (isValidTab(saved)) return saved;
  } catch {
    // ignore storage/window access errors
  }
  return 'scanner';
}

export function App() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [session, setSession] = useState<Session | null>(null);
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>(getInitialActiveTab);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [logs, setLogs] = useState<ScanLog[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [isSetupModalOpen, setIsSetupModalOpen] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(soundManager.getMuted());

  const currentlyOnSite = useMemo(
    () => getCurrentlyOnSiteCount(logs, employees),
    [logs, employees]
  );

  const { admissionsToday, departuresToday } = useMemo(
    () => computeAttendanceSummary(logs),
    [logs]
  );

  // Apply theme class to <html> on theme state changes
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Persist active tab across page refreshes
  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_TAB_KEY, activeTab);
      if (window.location.hash !== `#${activeTab}`) {
        window.history.replaceState(null, '', `#${activeTab}`);
      }
    } catch {
      // ignore storage/history errors
    }
  }, [activeTab]);

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

const TAB_SESSION_KEY = 'km100_tab_session_active';

  // Require login on a fresh tab/app open, but keep the session when refreshing the same page
  useEffect(() => {
    let isMounted = true;
    let unsubscribe = () => {};

    const initAuth = async () => {
      let hasTabSession = false;
      try {
        hasTabSession = sessionStorage.getItem(TAB_SESSION_KEY) === '1';
      } catch {
        hasTabSession = false;
      }

      try {
        if (!hasTabSession) {
          await authService.signOut('local');
          if (isMounted) setSession(null);
        } else if (isSupabaseConfigured && supabase) {
          const { data, error } = await supabase.auth.getSession();
          if (error) console.error('Error fetching Supabase auth session:', error);
          if (isMounted) setSession(data.session);
          if (!data.session) sessionStorage.removeItem(TAB_SESSION_KEY);
        } else {
          const { data } = await authService.getSession();
          if (isMounted) setSession(data.session);
          if (!data.session) sessionStorage.removeItem(TAB_SESSION_KEY);
        }
      } catch (err) {
        console.error('Failed to initialize auth session:', err);
      } finally {
        if (isMounted) setIsAuthChecking(false);
      }

      if (!isMounted) return;

      if (isSupabaseConfigured && supabase) {
        const { data: { subscription } } = supabase.auth.onAuthStateChange(
          (event, currentSession) => {
            if (!isMounted) return;
            if (event === 'INITIAL_SESSION' && !hasTabSession) return;
            if (!currentSession) {
              try {
                sessionStorage.removeItem(TAB_SESSION_KEY);
              } catch {
                // ignore
              }
            }
            setSession(currentSession);
          }
        );
        unsubscribe = () => subscription.unsubscribe();
      } else {
        const { data: { subscription } } = authService.onAuthStateChange(
          (_event, currentSession) => {
            if (!isMounted) return;
            if (!currentSession) {
              try {
                sessionStorage.removeItem(TAB_SESSION_KEY);
              } catch {
                // ignore
              }
            }
            setSession(currentSession);
          }
        );
        unsubscribe = () => subscription.unsubscribe();
      }
    };

    initAuth();

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  const reloadData = useCallback(async () => {
    if (!session) return;
    try {
      const [empList, logList] = await Promise.all([
        portalService.getEmployees(),
        portalService.getScanLogs(),
      ]);
      const deptList = await portalService.getDepartments(empList);
      setEmployees(empList);
      setLogs(logList);
      setDepartments(deptList);
    } catch (err) {
      console.error('Failed to reload portal data:', err);
    }
  }, [session]);

  // Load all personnel and scan data only once authenticated
  useEffect(() => {
    if (!session) return;

    let isMounted = true;
    const fetchData = async () => {
      try {
        const [empList, logList] = await Promise.all([
          portalService.getEmployees(),
          portalService.getScanLogs(),
        ]);
        const deptList = await portalService.getDepartments(empList);
        if (isMounted) {
          setEmployees(empList);
          setLogs(logList);
          setDepartments(deptList);
        }
      } catch (err) {
        console.error('Failed to load portal data:', err);
      }
    };
    fetchData();
    return () => {
      isMounted = false;
    };
  }, [session]);

  // Keep live feed and on-site count in sync with Supabase Realtime when authenticated
  useEffect(() => {
    if (!session) return;
    const unsubscribeEmployees = portalService.subscribeToEmployees(reloadData);
    const unsubscribeLogs = portalService.subscribeToScanLogs(reloadData);
    const unsubscribeDepartments = portalService.subscribeToDepartments(reloadData);
    return () => {
      unsubscribeEmployees();
      unsubscribeLogs();
      unsubscribeDepartments();
    };
  }, [session, reloadData]);

  const handleAddDepartment = useCallback(async (name: string): Promise<string[]> => {
    const updated = await portalService.addDepartment(name, employees);
    setDepartments(updated);
    return updated;
  }, [employees]);

  const handleDeleteDepartment = useCallback(async (name: string): Promise<string[]> => {
    const updated = await portalService.deleteDepartment(name, employees);
    setDepartments(updated);
    return updated;
  }, [employees]);

  // Audio mute toggle
  const handleToggleMute = () => {
    const next = soundManager.toggleMute();
    setIsMuted(next);
  };

  const handleScanRecorded = (log?: ScanLog) => {
    if (log) {
      setLogs((prev) => [log, ...prev.filter((l) => l.id !== log.id)]);
    }
    reloadData();
  };

  const handleEmployeeCreated = (newEmp: Employee) => {
    setEmployees((prev) => [...prev, newEmp]);
    reloadData();
  };

  const handleSignOut = async () => {
    try {
      try {
        sessionStorage.removeItem('km100_tab_session_active');
      } catch {
        // ignore
      }
      await authService.signOut();
      setSession(null);
      setEmployees([]);
      setLogs([]);
    } catch (err) {
      console.error('Failed to sign out:', err);
    }
  };

  // 1. Initial Auth Verification Splash
  if (isAuthChecking) {
    return (
      <div className="min-h-screen w-full flex flex-col items-center justify-center bg-slate-50 dark:bg-[#0d0f12] text-slate-900 dark:text-white font-sans p-4 transition-colors">
        <div className="flex flex-col items-center space-y-4">
          <div className="w-16 h-16 rounded-2xl overflow-hidden border border-slate-200 dark:border-[#222730] p-2 bg-white dark:bg-[#16191e] shadow-md animate-pulse flex items-center justify-center">
            <img
              src="/km100-logo.png"
              alt="KM100 Logo"
              width={48}
              height={48}
              className="w-full h-full object-contain"
            />
          </div>
          <div className="flex items-center space-x-2 text-sm font-semibold text-slate-600 dark:text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-orange-600 dark:text-orange-400" />
            <span>Verifying KM100 Admin Session...</span>
          </div>
        </div>
      </div>
    );
  }

  // 2. Unauthenticated: Render Admin Login Only (Hide Navbars, Scanner, Personnel Data)
  if (!session) {
    return (
      <LoginView
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onLoginSuccess={(newSession) => {
          try {
            sessionStorage.setItem('km100_tab_session_active', '1');
          } catch {
            // ignore
          }
          setSession(newSession);
        }}
      />
    );
  }

  // 3. Authenticated Admin Session: Full Application
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0d0f12] dark:text-white flex flex-col font-sans selection:bg-orange-600 selection:text-white transition-colors">
      {/* Top Navbar with Sign Out */}
      <Navbar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        isSupabaseLive={isSupabaseConfigured}
        onOpenSetupModal={() => setIsSetupModalOpen(true)}
        isMuted={isMuted}
        onToggleMute={handleToggleMute}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onSignOut={handleSignOut}
        userEmail={session.user.email}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6">
        <h1 className="sr-only">KM100 Skills &amp; Training Center — Staff Access &amp; Attendance Portal</h1>

        {/* Real-time KPI Metric Cards */}
        <KPISummaryBar
          activePersonnel={employees.filter((e) => e.status === 'Active').length}
          currentlyOnSite={currentlyOnSite}
          admissionsToday={admissionsToday}
          departuresToday={departuresToday}
        />

        {/* Tab Views */}
        {activeTab === 'scanner' && (
          <ScannerView
            onScanRecorded={handleScanRecorded}
            recentLogs={logs}
            employees={employees}
          />
        )}

        <Suspense
          fallback={
            <div className="py-16 flex items-center justify-center text-xs font-semibold text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-orange-600 dark:text-orange-400 mr-2" />
              <span>Loading view...</span>
            </div>
          }
        >
          {activeTab === 'generator' && (
            <GeneratorView
              onEmployeeCreated={handleEmployeeCreated}
              existingEmployees={employees}
              departments={departments}
              onAddDepartment={handleAddDepartment}
              onDeleteDepartment={handleDeleteDepartment}
            />
          )}

          {activeTab === 'directory' && (
            <DirectoryView
              employees={employees}
              logs={logs}
              departments={departments}
              onAddDepartment={handleAddDepartment}
              onDeleteDepartment={handleDeleteDepartment}
              onEmployeeUpdated={reloadData}
            />
          )}

          {activeTab === 'logs' && <LogsView logs={logs} employees={employees} onLogRecorded={reloadData} />}
        </Suspense>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white dark:border-[#222730] dark:bg-[#0d0f12] py-4 text-center text-xs text-slate-500 dark:text-slate-400 transition-colors">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-orange-700 dark:text-orange-400">KM100 Skills &amp; Training Center, Inc.</span> • Staff Access &amp; Attendance Portal
          </div>
          <div className="flex items-center space-x-3 text-[11px]">
            <button
              onClick={() => setIsSetupModalOpen(true)}
              className="text-orange-700 hover:text-orange-800 dark:text-orange-400 dark:hover:text-orange-300 hover:underline cursor-pointer font-medium"
            >
              Supabase Configuration
            </button>
            <span>•</span>
            <span>CR80 Badge Standard 2026</span>
          </div>
        </div>
      </footer>

      {/* Setup / Database Configuration Modal */}
      {isSetupModalOpen && (
        <Suspense fallback={null}>
          <SetupModal
            isOpen={isSetupModalOpen}
            onClose={() => setIsSetupModalOpen(false)}
            onResetData={reloadData}
          />
        </Suspense>
      )}
    </div>
  );
}

export default App;
