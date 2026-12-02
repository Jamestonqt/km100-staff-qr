import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type {
  Html5Qrcode as Html5QrcodeInstance,
  Html5QrcodeCameraScanConfig,
} from 'html5-qrcode';
import confetti from 'canvas-confetti';
import {
  Camera,
  CameraOff,
  Flashlight,
  ShieldAlert,
  LogIn,
  LogOut,
  Clock,
  Sparkles,
  AlertTriangle,
  Search,
  Upload,
  RefreshCw,
} from 'lucide-react';
import type {
  Employee,
  ScanLog,
  ScanType,
  VerificationStatus,
} from '../types/database';
import { portalService } from '../lib/supabase';
import { parseQRPayload, getInitials } from '../utils/qr';
import { soundManager } from '../utils/audio';
import { getLatestTodayValidLog } from '../utils/presence';

interface ScannerViewProps {
  onScanRecorded: (log?: ScanLog) => void;
  recentLogs: ScanLog[];
  employees?: Employee[];
}

interface VerificationResult {
  status: ScanResultStatus;
  message: string;
  scanType: ScanType;
  timestamp: string;
  employee?: Employee | null;
  scannedCode: string;
}

type ScanResultStatus =
  | VerificationStatus
  | 'ALREADY_LOGGED_IN'
  | 'NOT_LOGGED_IN'
  | 'ALREADY_LOGGED_OUT'
  | 'ALREADY_ON_SITE'
  | 'NOT_ON_SITE';

type BannerTone = 'green' | 'blue' | 'amber' | 'red';

const BANNER_BG: Record<BannerTone, string> = {
  green: 'bg-emerald-600 text-white shadow-lg shadow-emerald-950/20',
  blue: 'bg-blue-600 text-white shadow-lg shadow-blue-950/20',
  amber: 'bg-amber-500 text-slate-950 font-bold shadow-lg shadow-amber-950/20',
  red: 'bg-rose-600 text-white shadow-lg shadow-rose-950/20',
};

const BANNER_BORDER: Record<BannerTone, string> = {
  green: 'border-emerald-500 dark:border-emerald-500/80',
  blue: 'border-blue-500 dark:border-blue-500/80',
  amber: 'border-amber-500 dark:border-amber-500/80',
  red: 'border-rose-500 dark:border-rose-500/80',
};

function getBannerTitle(status: ScanResultStatus, scanType: ScanType): string {
  if (status === 'VALID') {
    return scanType === 'CHECK_IN' ? 'LOGIN RECORDED' : 'LOGOUT RECORDED';
  }
  if (status === 'ALREADY_LOGGED_IN' || status === 'ALREADY_ON_SITE') return 'ALREADY LOGGED IN';
  if (status === 'NOT_LOGGED_IN' || status === 'NOT_ON_SITE') return 'NOT LOGGED IN';
  if (status === 'ALREADY_LOGGED_OUT') return 'ALREADY LOGGED OUT';
  if (status === 'DUPLICATE_SCAN') return 'PLEASE WAIT';
  return 'ACCESS DENIED';
}

function getBannerTone(status: ScanResultStatus, scanType: ScanType): BannerTone {
  if (status === 'VALID') {
    return scanType === 'CHECK_IN' ? 'green' : 'blue';
  }
  if (
    status === 'ALREADY_LOGGED_IN' ||
    status === 'ALREADY_LOGGED_OUT' ||
    status === 'NOT_LOGGED_IN' ||
    status === 'ALREADY_ON_SITE' ||
    status === 'NOT_ON_SITE' ||
    status === 'DUPLICATE_SCAN'
  ) {
    return 'amber';
  }
  return 'red';
}

const SCAN_COOLDOWN_MS = 4000;

function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 768;
}

export const ScannerView: React.FC<ScannerViewProps> = ({ onScanRecorded, recentLogs, employees = [] }) => {
  // Fast lookup map for employee profile photos in Recent Campus Activity
  const employeePhotoMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const emp of employees) {
      if (!emp.photo_url) continue;
      if (emp.id) map.set(emp.id, emp.photo_url);
      if (emp.employee_code) map.set(emp.employee_code.trim().toUpperCase(), emp.photo_url);
    }
    return map;
  }, [employees]);
  // Scanner Controls
  const [scanType, setScanType] = useState<ScanType>('CHECK_IN');

  // Camera State
  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [isStartingCamera, setIsStartingCamera] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [hasTorch, setHasTorch] = useState<boolean>(false);

  // Manual & Verification State
  const [manualCode, setManualCode] = useState<string>('');
  const [lastResult, setLastResult] = useState<VerificationResult | null>(null);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);

  // Anti-passback / cooldown: map of code -> timestamp (ms)
  const cooldownRef = useRef<Map<string, number>>(new Map());
  const scannerInstanceRef = useRef<Html5QrcodeInstance | null>(null);
  const isProcessingScanRef = useRef<boolean>(false);
  const userSelectedCameraRef = useRef<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Live ref to prevent stale closure when toggling TIME IN / TIME OUT while camera is running
  const scanModeRef = useRef<ScanType>(scanType);

  useEffect(() => {
    scanModeRef.current = scanType;
  }, [scanType]);

  // Live ref to the activity feed so the "already on-site" banner can report
  // the original Time In without adding a dependency to the verify callback.
  const recentLogsRef = useRef<ScanLog[]>(recentLogs);
  useEffect(() => {
    recentLogsRef.current = recentLogs;
  }, [recentLogs]);

  const handleScanTypeChange = (next: ScanType) => {
    scanModeRef.current = next;
    setScanType(next);
  };

  // Populate cameras
  useEffect(() => {
    import('html5-qrcode')
      .then(({ Html5Qrcode }) => Html5Qrcode.getCameras())
      .then((devices) => {
        if (devices && devices.length > 0) {
          const list = devices.map((d) => ({ id: d.id, label: d.label || `Camera ${d.id.substring(0, 5)}` }));
          setCameras(list);
          // On desktop, pre-select a back/rear camera if labeled; on mobile, keep
          // selectedCameraId unset so startScanner defaults to { facingMode: "environment" }
          if (!isMobileDevice()) {
            const backCam = devices.find((d) => d.label.toLowerCase().includes('back') || d.label.toLowerCase().includes('rear') || d.label.toLowerCase().includes('environment'));
            if (backCam) {
              setSelectedCameraId(backCam.id);
            }
          }
        }
      })
      .catch((err) => {
        console.warn('Camera enumeration error (permissions may be requested upon start):', err);
      });

    return () => {
      if (scannerInstanceRef.current) {
        try {
          if (scannerInstanceRef.current.isScanning) {
            scannerInstanceRef.current.stop().catch(console.error);
          }
          scannerInstanceRef.current.clear();
        } catch {
          // ignore
        }
        scannerInstanceRef.current = null;
      }
    };
  }, []);

  // Verification Logic
  const handleVerifyPayload = useCallback(
    async (rawCodeOrJson: string) => {
      if (isProcessingScanRef.current) return;
      isProcessingScanRef.current = true;
      setIsVerifying(true);

      const currentScanType = scanModeRef.current;

      const parsed = parseQRPayload(rawCodeOrJson);
      const codeToVerify = parsed.code || 'UNKNOWN';
      const now = Date.now();
      const formattedTime = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });

      // Anti-Passback Cooldown Check per Badge Code (3-5s lock, 4000ms)
      const upperCode = codeToVerify.toUpperCase();
      const lastScannedTime = cooldownRef.current.get(upperCode);
      if (lastScannedTime && now - lastScannedTime < SCAN_COOLDOWN_MS) {
        const remainingSec = Math.max(1, Math.ceil((SCAN_COOLDOWN_MS - (now - lastScannedTime)) / 1000));
        soundManager.playWarningBeep();

        setLastResult({
          status: 'DUPLICATE_SCAN',
          message: `Badge ${codeToVerify} was just scanned. Please wait ${remainingSec}s before scanning again.`,
          scanType: currentScanType,
          timestamp: formattedTime,
          scannedCode: codeToVerify,
        });

        setTimeout(() => {
          isProcessingScanRef.current = false;
          setIsVerifying(false);
        }, 1000);
        return;
      }

      // Check format validity
      if (!parsed.validFormat) {
        soundManager.playDeniedBuzzer();

        const newLog = await portalService.recordScanLog({
          employee_id: null,
          employee_code: codeToVerify,
          employee_name: 'Unknown / Unregistered',
          department: 'Unknown',
          scan_type: currentScanType,
          verification_status: 'INVALID_QR',
        });

        setLastResult({
          status: 'INVALID_QR',
          message: 'Invalid or inactive QR badge. Please verify with HR / Admin.',
          scanType: currentScanType,
          timestamp: formattedTime,
          scannedCode: codeToVerify,
        });

        onScanRecorded(newLog);
        setTimeout(() => {
          isProcessingScanRef.current = false;
          setIsVerifying(false);
        }, 1500);
        return;
      }

      // Look up employee in database
      const employee = await portalService.findEmployeeByCode(codeToVerify);

      if (!employee) {
        soundManager.playDeniedBuzzer();

        const newLog = await portalService.recordScanLog({
          employee_id: null,
          employee_code: codeToVerify,
          employee_name: 'Unknown / Unregistered',
          department: 'Unknown',
          scan_type: currentScanType,
          verification_status: 'INVALID_QR',
        });

        setLastResult({
          status: 'INVALID_QR',
          message: 'Invalid or inactive QR badge. Please verify with HR / Admin.',
          scanType: currentScanType,
          timestamp: formattedTime,
          scannedCode: codeToVerify,
        });

        onScanRecorded(newLog);
        setTimeout(() => {
          isProcessingScanRef.current = false;
          setIsVerifying(false);
        }, 1500);
        return;
      }

      // If token is present in payload, verify token matches
      if (parsed.token && parsed.token !== employee.qr_token) {
        soundManager.playDeniedBuzzer();

        const newLog = await portalService.recordScanLog({
          employee_id: employee.id,
          employee_code: employee.employee_code,
          employee_name: employee.full_name,
          department: employee.department,
          scan_type: currentScanType,
          verification_status: 'INVALID_QR',
        });

        setLastResult({
          status: 'INVALID_QR',
          message: 'Invalid or inactive QR badge. Please verify with HR / Admin.',
          scanType: currentScanType,
          timestamp: formattedTime,
          employee,
          scannedCode: employee.employee_code,
        });

        onScanRecorded(newLog);
        setTimeout(() => {
          isProcessingScanRef.current = false;
          setIsVerifying(false);
        }, 1500);
        return;
      }

      // Check Employee Status
      if (employee.status !== 'Active') {
        soundManager.playDeniedBuzzer();

        const newLog = await portalService.recordScanLog({
          employee_id: employee.id,
          employee_code: employee.employee_code,
          employee_name: employee.full_name,
          department: employee.department,
          scan_type: currentScanType,
          verification_status: 'INACTIVE_STAFF',
        });

        setLastResult({
          status: 'INACTIVE_STAFF',
          message: 'Invalid or inactive QR badge. Please verify with HR / Admin.',
          scanType: currentScanType,
          timestamp: formattedTime,
          employee,
          scannedCode: employee.employee_code,
        });

        onScanRecorded(newLog);
        setTimeout(() => {
          isProcessingScanRef.current = false;
          setIsVerifying(false);
        }, 1500);
        return;
      }

      // Check Employee-level Cooldown (3-5s lock, 4000ms)
      const lastScannedEmployee =
        cooldownRef.current.get(employee.id) ||
        cooldownRef.current.get(employee.employee_code.toUpperCase());

      if (lastScannedEmployee && now - lastScannedEmployee < SCAN_COOLDOWN_MS) {
        const remainingSec = Math.max(1, Math.ceil((SCAN_COOLDOWN_MS - (now - lastScannedEmployee)) / 1000));
        soundManager.playWarningBeep();

        setLastResult({
          status: 'DUPLICATE_SCAN',
          message: `${employee.full_name} (${employee.employee_code}) was just scanned. Please wait ${remainingSec}s before scanning again.`,
          scanType: currentScanType,
          timestamp: formattedTime,
          employee,
          scannedCode: employee.employee_code,
        });

        setTimeout(() => {
          isProcessingScanRef.current = false;
          setIsVerifying(false);
        }, 1000);
        return;
      }

      const updateCooldownForEmployee = () => {
        const t = Date.now();
        cooldownRef.current.set(upperCode, t);
        cooldownRef.current.set(employee.employee_code.toUpperCase(), t);
        cooldownRef.current.set(employee.id, t);
      };

      // Strict Alternating Attendance State Validation (Asia/Manila today)
      const [dbLatestLog, inMemoryLatestLog] = await Promise.all([
        portalService.getLatestTodayLogForEmployee(employee.id, employee.employee_code),
        Promise.resolve(getLatestTodayValidLog(recentLogsRef.current, employee.id, employee.employee_code)),
      ]);

      let latestLogToday: ScanLog | null = null;
      if (dbLatestLog && inMemoryLatestLog) {
        latestLogToday =
          new Date(dbLatestLog.scanned_at).getTime() >= new Date(inMemoryLatestLog.scanned_at).getTime()
            ? dbLatestLog
            : inMemoryLatestLog;
      } else {
        latestLogToday = dbLatestLog || inMemoryLatestLog;
      }

      // Rule 1: When mode is LOGIN (Time In)
      if (currentScanType === 'CHECK_IN') {
        if (latestLogToday?.scan_type === 'CHECK_IN') {
          updateCooldownForEmployee();
          soundManager.playWarningBeep();

          setLastResult({
            status: 'ALREADY_LOGGED_IN',
            message: `ALREADY LOGGED IN — ${employee.full_name} is already logged in. Please scan Logout instead.`,
            scanType: currentScanType,
            timestamp: formattedTime,
            employee,
            scannedCode: employee.employee_code,
          });

          setTimeout(() => {
            isProcessingScanRef.current = false;
            setIsVerifying(false);
          }, 1500);
          return;
        }
      }

      // Rule 2: When mode is LOGOUT (Time Out)
      if (currentScanType === 'CHECK_OUT') {
        if (!latestLogToday) {
          updateCooldownForEmployee();
          soundManager.playWarningBeep();

          setLastResult({
            status: 'NOT_LOGGED_IN',
            message: `NOT LOGGED IN — ${employee.full_name} hasn't logged in yet today. Please scan Login first.`,
            scanType: currentScanType,
            timestamp: formattedTime,
            employee,
            scannedCode: employee.employee_code,
          });

          setTimeout(() => {
            isProcessingScanRef.current = false;
            setIsVerifying(false);
          }, 1500);
          return;
        }

        if (latestLogToday.scan_type === 'CHECK_OUT') {
          updateCooldownForEmployee();
          soundManager.playWarningBeep();

          setLastResult({
            status: 'ALREADY_LOGGED_OUT',
            message: `ALREADY LOGGED OUT — ${employee.full_name}, you have already logged out.`,
            scanType: currentScanType,
            timestamp: formattedTime,
            employee,
            scannedCode: employee.employee_code,
          });

          setTimeout(() => {
            isProcessingScanRef.current = false;
            setIsVerifying(false);
          }, 1500);
          return;
        }
      }

      // VALID SCAN! Strict alternating state passes and cooldown is satisfied.
      const nextOnSite = currentScanType === 'CHECK_IN';

      updateCooldownForEmployee();
      soundManager.playSuccessChime();

      if (currentScanType === 'CHECK_IN') {
        const prefersReducedMotion = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!prefersReducedMotion) {
          confetti({
            particleCount: 40,
            spread: 60,
            origin: { y: 0.7 },
            colors: ['#10b981', '#14b8a6', '#06b6d4'],
          });
        }
      }

      await portalService.setEmployeeOnSite(employee.id, nextOnSite);

      const newLog = await portalService.recordScanLog({
        employee_id: employee.id,
        employee_code: employee.employee_code,
        employee_name: employee.full_name,
        department: employee.department,
        scan_type: currentScanType,
        verification_status: 'VALID',
      });

      setLastResult({
        status: 'VALID',
        message:
          currentScanType === 'CHECK_IN'
            ? `Welcome, ${employee.full_name} — Login recorded at ${formattedTime}.`
            : `Goodbye, ${employee.full_name} — Logout recorded at ${formattedTime}.`,
        scanType: currentScanType,
        timestamp: formattedTime,
        employee,
        scannedCode: employee.employee_code,
      });

      onScanRecorded(newLog);
      setTimeout(() => {
        isProcessingScanRef.current = false;
        setIsVerifying(false);
      }, 1500);
    },
    [onScanRecorded]
  );

  // Keep a live ref to handleVerifyPayload to avoid stale callbacks
  const handleVerifyPayloadRef = useRef(handleVerifyPayload);
  useEffect(() => {
    handleVerifyPayloadRef.current = handleVerifyPayload;
  }, [handleVerifyPayload]);

  // Hardware barcode/QR scanner listener (USB HID keyboard emulation)
  useEffect(() => {
    let buffer = '';
    let lastKeyTime = Date.now();

    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept when user is typing into an input field or textarea
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }

      const now = Date.now();
      // Hardware scanners type at very high speed (<100ms per character)
      if (now - lastKeyTime > 120) {
        buffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        if (buffer.length >= 2) {
          const code = buffer.trim();
          buffer = '';
          handleVerifyPayloadRef.current(code);
        }
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Safely stop scanner
  const stopScanner = async () => {
    if (scannerInstanceRef.current) {
      try {
        if (scannerInstanceRef.current.isScanning) {
          await scannerInstanceRef.current.stop();
        }
        scannerInstanceRef.current.clear();
      } catch (err) {
        console.warn('Error while stopping scanner:', err);
      }
      scannerInstanceRef.current = null;
    }
    setIsScanning(false);
    setHasTorch(false);
    setTorchOn(false);
  };

  // Start Scanner with robust fallbacks
  const startScanner = async () => {
    setCameraError(null);
    setIsStartingCamera(true);

    // Stop any existing instance first
    await stopScanner();

    // Check secure context
    if (
      typeof window !== 'undefined' &&
      window.isSecureContext === false &&
      location.hostname !== 'localhost' &&
      location.hostname !== '127.0.0.1'
    ) {
      setCameraError(
        'Camera access requires a secure connection (HTTPS or localhost). If opening on mobile via local network IP, browsers block live camera video streams. Please use the "Upload / Snap Photo" button below or manual code entry.'
      );
      setIsStartingCamera(false);
      return;
    }

    try {
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
      const scanner = new Html5Qrcode('qr-reader-container', {
        // Skip 1D barcode decoding entirely — only QR codes are valid badges.
        // Use ZXing consistently across desktop webcams and mobile browsers.
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        experimentalFeatures: {
          useBarCodeDetectorIfSupported: false,
        },
        verbose: false,
      });
      scannerInstanceRef.current = scanner;

      const isMobile = isMobileDevice();

      // Full-frame scanning (omit qrbox) so badges anywhere in the camera
      // feed decode reliably on both desktop webcams and mobile cameras.
      const config: Html5QrcodeCameraScanConfig = {
        fps: 20,
        disableFlip: false,
      };

      // Multi-tier camera initialization:
      // - Desktop (!isMobile): HD 1280x720 ideal constraints with selectedCameraId or rear/front fallback
      // - Mobile (isMobile): { facingMode: "environment" } primary (unless user manually picked a lens)
      //   with portrait-friendly aspectRatio: { ideal: 1.0 } (no forced landscape 1280x720)
      const tryStart = async (
        cameraConfig: string | MediaTrackConstraints,
        useConstrainedVideo: boolean = true
      ) => {
        const deviceConstraint: MediaTrackConstraints =
          typeof cameraConfig === 'string' ? { deviceId: cameraConfig } : cameraConfig;

        const videoConstraints: MediaTrackConstraints = useConstrainedVideo
          ? isMobile
            ? {
                ...deviceConstraint,
                aspectRatio: { ideal: 1.0 },
              }
            : {
                ...deviceConstraint,
                width: { ideal: 1280 },
                height: { ideal: 720 },
              }
          : deviceConstraint;

        await scanner.start(
          cameraConfig,
          {
            ...config,
            videoConstraints,
          },
          (decodedText) => {
            handleVerifyPayloadRef.current(decodedText);
          },
          () => {
            // Frame scanned without QR code - ignore
          }
        );
      };

      try {
        if (isMobile) {
          if (userSelectedCameraRef.current && selectedCameraId) {
            await tryStart(selectedCameraId, true);
          } else {
            await tryStart({ facingMode: 'environment' }, true);
          }
        } else if (selectedCameraId) {
          await tryStart(selectedCameraId, true);
        } else {
          await tryStart({ facingMode: 'environment' }, true);
        }
      } catch (primaryErr) {
        console.warn('Primary camera start failed, attempting fallback...', primaryErr);
        try {
          if (isMobile) {
            await tryStart({ facingMode: 'environment' }, false);
          } else {
            await tryStart({ facingMode: 'user' }, true);
          }
        } catch (secondaryErr) {
          console.warn('Secondary camera start failed, attempting unconstrained fallback...', secondaryErr);
          if (!isMobile && cameras.length > 0) {
            await tryStart(cameras[0].id, false);
          } else {
            await tryStart({ facingMode: 'user' }, false);
          }
        }
      }

      setIsScanning(true);

      // Ensure <video> has playsInline & muted (critical for iOS Safari / mobile Chrome)
      // and apply continuous autofocus on the active MediaStreamTrack when supported.
      try {
        const videoEl = document.querySelector('#qr-reader-container video') as HTMLVideoElement | null;
        if (videoEl) {
          videoEl.setAttribute('playsinline', 'true');
          videoEl.playsInline = true;
          videoEl.muted = true;
          videoEl.style.transform = 'none';

          const stream = videoEl.srcObject as MediaStream | null;
          const videoTrack = stream?.getVideoTracks()?.[0];
          if (videoTrack) {
            try {
              const focusConstraints = {
                advanced: [{ focusMode: 'continuous' }],
              } as unknown as MediaTrackConstraints;
              await videoTrack.applyConstraints(focusConstraints);
            } catch {
              // Continuous autofocus not supported by this lens/browser
            }
          }
        }
      } catch {
        // Video element inspection failed — ignore
      }

      // Check flashlight/torch capability
      try {
        const trackCapabilities = scanner.getRunningTrackCapabilities();
        if (trackCapabilities && 'torch' in trackCapabilities) {
          setHasTorch(true);
        }
      } catch {
        // Torch capability not supported on this browser/camera
      }

      // Re-query camera devices now that permissions have been granted
      try {
        const { Html5Qrcode } = await import('html5-qrcode');
        const devices = await Html5Qrcode.getCameras();
        if (devices && devices.length > 0) {
          const list = devices.map((d) => ({
            id: d.id,
            label: d.label || `Camera ${d.id.substring(0, 5)}`,
          }));
          setCameras(list);

          // Sync the dropdown with the camera that actually started, and fall
          // back to the rear/environment camera when nothing was chosen.
          let activeId = '';
          try {
            activeId = scanner.getRunningTrackSettings().deviceId || '';
          } catch {
            // Track settings unavailable — ignore
          }
          const backCam = devices.find(
            (d) =>
              d.label.toLowerCase().includes('back') ||
              d.label.toLowerCase().includes('rear') ||
              d.label.toLowerCase().includes('environment')
          );
          if (activeId && devices.some((d) => d.id === activeId)) {
            setSelectedCameraId(activeId);
          } else if (!selectedCameraId && backCam) {
            setSelectedCameraId(backCam.id);
          }
        }
      } catch {
        // Ignore
      }
    } catch (err: unknown) {
      console.error('Camera start failed:', err);
      let errorMsg = 'Unable to access camera on this device.';
      const errStr = String(err);
      const errName = err instanceof Error ? err.name : '';

      if (errName === 'NotAllowedError' || errStr.includes('Permission') || errStr.includes('NotAllowed')) {
        errorMsg = 'Camera permission denied. Please allow camera access in your browser settings (look for the camera/lock icon in your address bar).';
      } else if (errName === 'NotFoundError' || errStr.includes('NotFound') || errStr.includes('DevicesNotFoundError')) {
        errorMsg = 'No camera device found. Please ensure your webcam is plugged in or use manual entry.';
      } else if (errName === 'NotReadableError' || errStr.includes('NotReadable') || errStr.includes('TrackStartError')) {
        errorMsg = 'Camera is currently in use by another application (e.g. Zoom, Teams, or another browser tab). Please close other apps and retry.';
      } else if (errName === 'OverconstrainedError' || errStr.includes('Overconstrained')) {
        errorMsg = 'Camera format not supported by this device. Try selecting a different camera from the dropdown.';
      } else if (err instanceof Error && err.message) {
        errorMsg = `Camera error: ${err.message}`;
      }

      setCameraError(errorMsg);
      await stopScanner();
    } finally {
      setIsStartingCamera(false);
    }
  };

  // Toggle Camera
  const toggleCamera = () => {
    if (isScanning || isStartingCamera) {
      stopScanner();
    } else {
      startScanner();
    }
  };

  // Scan file / photo fallback
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setIsVerifying(true);
      setCameraError(null);

      // Create a temporary scanner instance if one is not running
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
      let scanner = scannerInstanceRef.current;
      let shouldClean = false;
      if (!scanner) {
        scanner = new Html5Qrcode('qr-reader-container', {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          verbose: false,
        });
        shouldClean = true;
      }

      const decodedText = await scanner.scanFile(file, true);
      handleVerifyPayloadRef.current(decodedText);

      if (shouldClean) {
        scanner.clear();
      }
    } catch (err) {
      console.warn('File QR scan failed:', err);
      soundManager.playDeniedBuzzer();
      setLastResult({
        status: 'INVALID_QR',
        message: 'Invalid or inactive QR badge. Please verify with HR / Admin.',
        scanType: scanModeRef.current,
        timestamp: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
        scannedCode: 'FILE_UPLOAD',
      });
    } finally {
      setIsVerifying(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const toggleTorch = async () => {
    if (!scannerInstanceRef.current || !hasTorch) return;
    try {
      const advancedConstraint = {} as Record<string, boolean>;
      advancedConstraint.torch = !torchOn;
      await scannerInstanceRef.current.applyVideoConstraints({
        advanced: [advancedConstraint as MediaTrackConstraintSet],
      });
      setTorchOn(!torchOn);
    } catch (e) {
      console.warn('Torch toggle failed', e);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    handleVerifyPayloadRef.current(manualCode.trim());
    setManualCode('');
  };

  const bannerTone = lastResult
    ? getBannerTone(lastResult.status, lastResult.scanType)
    : null;
  const bannerTitle = lastResult
    ? getBannerTitle(lastResult.status, lastResult.scanType)
    : '';

  return (
    <div className="space-y-6">
        {/* Top Scanner Controls */}
      <div className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl p-4 sm:p-5 shadow-sm transition-colors flex flex-col md:flex-row items-center justify-between gap-4">
        {/* LOGIN / LOGOUT Segmented Switch */}
        <div className="flex items-center w-full md:w-auto bg-slate-100 dark:bg-[#0d0f12] p-1.5 rounded-xl border border-slate-200 dark:border-[#222730] transition-colors">
          <button
            onClick={() => handleScanTypeChange('CHECK_IN')}
            aria-label="Set scan mode to LOGIN"
            className={`flex-1 md:flex-initial min-h-[44px] flex items-center justify-center space-x-2 px-6 py-2.5 rounded-lg text-xs font-black transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 cursor-pointer ${
              scanType === 'CHECK_IN'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <LogIn className="w-4 h-4" />
            <span>LOGIN</span>
          </button>

          <button
            onClick={() => handleScanTypeChange('CHECK_OUT')}
            aria-label="Set scan mode to LOGOUT"
            className={`flex-1 md:flex-initial min-h-[44px] flex items-center justify-center space-x-2 px-6 py-2.5 rounded-lg text-xs font-black transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 cursor-pointer ${
              scanType === 'CHECK_OUT'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <LogOut className="w-4 h-4" />
            <span>LOGOUT</span>
          </button>
        </div>

        {/* Camera Selectors */}
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">

          {/* Camera Device Dropdown (if multiple) */}
          {cameras.length > 1 && (
            <select
              value={selectedCameraId}
              onChange={(e) => {
                userSelectedCameraRef.current = true;
                setSelectedCameraId(e.target.value);
              }}
              disabled={isScanning}
              aria-label="Select Video Camera"
              className="bg-slate-100 border border-slate-200 dark:bg-[#0d0f12] dark:border-[#222730] px-3.5 py-2.5 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-300 focus:outline-none disabled:opacity-50"
            >
              {cameras.map((c) => (
                <option key={c.id} value={c.id} className="bg-white text-slate-900 dark:bg-[#16191e] dark:text-white">
                  {c.label}
                </option>
              ))}
            </select>
          )}

          {/* Hidden File Input for Image / Camera Photo capture */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            aria-label="Upload QR badge image or snap photo"
            onChange={handleFileUpload}
            className="hidden"
            id="badge-photo-upload"
          />

          {/* Upload / Snap Photo Action */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Upload QR image or snap photo"
            className="min-h-[44px] flex items-center space-x-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 dark:bg-[#222730] dark:hover:bg-[#2c3340] dark:text-slate-200 dark:border-[#323946] text-xs font-bold transition-all cursor-pointer"
          >
            <Upload className="w-4 h-4 text-orange-500" />
            <span className="hidden sm:inline">Snap / Upload Photo</span>
          </button>

          {/* Start/Stop Camera Button */}
          <button
            onClick={toggleCamera}
            disabled={isStartingCamera}
            aria-label={isScanning ? 'Stop attendance camera scanner' : 'Start attendance camera scanner'}
            className={`min-h-[44px] flex items-center space-x-2 px-5 py-2.5 rounded-xl text-xs font-black transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 cursor-pointer ${
              isScanning
                ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-sm'
                : 'bg-orange-600 hover:bg-orange-500 text-white shadow-sm'
            }`}
          >
            {isStartingCamera ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Starting...</span>
              </>
            ) : isScanning ? (
              <>
                <CameraOff className="w-4 h-4" />
                <span>Stop Scanner</span>
              </>
            ) : (
              <>
                <Camera className="w-4 h-4" />
                <span>Start Scanner</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Main Grid: Live Scanner & Verification Result */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column (7 cols): Camera Viewfinder + Manual Entry */}
        <div className="lg:col-span-7 space-y-4">
          <div className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl p-5 shadow-sm transition-colors relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center space-x-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    isScanning ? 'bg-orange-500 animate-ping motion-reduce:animate-none' : 'bg-slate-400 dark:bg-slate-600'
                  }`}
                />
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-200">
                  Attendance Scanner • KM100 Staff
                </h3>
              </div>

              {hasTorch && isScanning && (
                <button
                  onClick={toggleTorch}
                  aria-label={torchOn ? 'Turn off camera flashlight' : 'Turn on camera flashlight'}
                  className={`p-1.5 rounded-lg border text-xs flex items-center space-x-1 ${
                    torchOn
                      ? 'bg-orange-500 border-orange-400 text-slate-950 font-bold'
                      : 'bg-slate-100 border-slate-300 text-slate-700 dark:bg-[#222730] dark:border-[#323946] dark:text-slate-300'
                  }`}
                >
                  <Flashlight className="w-3.5 h-3.5" />
                  <span>{torchOn ? 'Torch On' : 'Torch'}</span>
                </button>
              )}
            </div>

            {/* Video Feed Box with Flexible Responsive Aspect */}
            <div className="relative w-full aspect-square sm:aspect-4/3 max-w-xl mx-auto max-h-[420px] bg-slate-950 dark:bg-[#0d0f12] rounded-xl overflow-hidden border border-slate-300 dark:border-[#222730] flex items-center justify-center">
              {/* html5-qrcode target div - ALWAYS present and sized in DOM (un-cropped, un-mirrored) */}
              <div
                id="qr-reader-container"
                className="w-full h-full overflow-hidden flex items-center justify-center [&_video]:w-full [&_video]:h-full [&_video]:object-cover sm:[&_video]:object-contain [&_video]:transform-none [&_video]:scale-x-100"
              />

              {/* Subtle Full-Frame Corner Guides */}
              {isScanning && (
                <div className="pointer-events-none absolute inset-4 border border-white/10 rounded-lg flex flex-col justify-between z-10">
                  <div className="flex justify-between">
                    <div className="w-6 h-6 border-t-2 border-l-2 border-orange-500" />
                    <div className="w-6 h-6 border-t-2 border-r-2 border-orange-500" />
                  </div>
                  <div className="flex justify-between">
                    <div className="w-6 h-6 border-b-2 border-l-2 border-orange-500" />
                    <div className="w-6 h-6 border-b-2 border-r-2 border-orange-500" />
                  </div>
                </div>
              )}

              {/* Standby Idle State Overlay (renders when not scanning) */}
              {!isScanning && !cameraError && (
                <div className="absolute inset-0 z-10 bg-slate-100 dark:bg-[#0d0f12] flex flex-col items-center justify-center p-6 text-center space-y-3 transition-colors">
                  <div className="w-16 h-16 mx-auto rounded-2xl bg-white border border-slate-300 dark:bg-[#12151a] dark:border-[#222730] flex items-center justify-center text-slate-400">
                    <Camera className="w-8 h-8 text-orange-500" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white">Scanner Standby</h4>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mt-1">
                      Click "Start Scanner" to open live video, snap a photo, or enter badge code below.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      onClick={startScanner}
                      disabled={isStartingCamera}
                      aria-label="Activate camera scanner"
                      className="min-h-[44px] px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-xs font-bold text-white transition-colors cursor-pointer flex items-center space-x-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                    >
                      {isStartingCamera ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Starting Camera...</span>
                        </>
                      ) : (
                        <>
                          <Camera className="w-3.5 h-3.5" />
                          <span>Start Live Camera</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 dark:bg-[#222730] dark:hover:bg-[#2c3340] dark:text-slate-300 dark:border-[#323946] text-xs font-bold transition-colors cursor-pointer flex items-center space-x-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                    >
                      <Upload className="w-3.5 h-3.5 text-orange-500" />
                      <span>Snap / Upload Photo</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Camera Error Message Overlay */}
              {cameraError && (
                <div className="absolute inset-0 z-20 bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center">
                  <AlertTriangle className="w-10 h-10 text-rose-500 mb-2" />
                  <h4 className="text-xs font-bold text-white uppercase tracking-wider mb-1">
                    Camera Access Alert
                  </h4>
                  <p className="text-xs text-rose-300 font-medium mb-4 max-w-sm leading-relaxed">
                    {cameraError}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      onClick={startScanner}
                      disabled={isStartingCamera}
                      className="px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-500 text-xs text-white font-bold cursor-pointer"
                    >
                      Retry Camera
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-2 rounded-lg bg-[#222730] hover:bg-[#2c3340] text-xs text-slate-200 border border-[#323946] font-bold cursor-pointer flex items-center space-x-1.5"
                    >
                      <Upload className="w-3.5 h-3.5 text-orange-400" />
                      <span>Upload or Snap Photo</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Manual Code Input Bar */}
            <form onSubmit={handleManualSubmit} className="mt-4 flex gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Enter Badge Code (e.g., KM100-001)..."
                  aria-label="Manual employee code input"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#222730] rounded-xl text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-orange-500 transition-colors"
                />
              </div>
              <button
                type="submit"
                disabled={isVerifying || !manualCode.trim()}
                aria-label="Verify entered badge code"
                className="min-h-[42px] px-5 py-2 bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white text-xs font-black rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 cursor-pointer"
              >
                Verify
              </button>
            </form>

          </div>
        </div>

        {/* Right Column (5 cols): Verification Result Card & Recent Activity */}
        <div className="lg:col-span-5 space-y-4">
          {/* High-Visibility Verification Result Card */}
          <div
            role="region"
            aria-label="Access Verification Status"
            className={`border rounded-2xl p-5 shadow-sm transition-all ${
              !lastResult || !bannerTone
                ? 'bg-white border-slate-200 dark:bg-[#16191e] dark:border-[#222730]'
                : `bg-white dark:bg-[#16191e] ${BANNER_BORDER[bannerTone]}`
            }`}
          >
            {/* Screen reader live announcement */}
            <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {lastResult
                ? lastResult.message.startsWith(`${bannerTitle} — `)
                  ? lastResult.message
                  : `${bannerTitle}: ${lastResult.message}`
                : 'Scanner is on standby'}
            </div>

            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-[#222730]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Access Verification Status
              </span>
              {lastResult && (
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center">
                  <Clock className="w-3 h-3 mr-1 text-orange-500" />
                  {lastResult.timestamp}
                </span>
              )}
            </div>

            {lastResult ? (
              <div className="mt-4 space-y-4">
                {/* Result Status Banner */}
                <div
                  className={`p-4 rounded-xl flex items-center space-x-3 ${
                    bannerTone ? BANNER_BG[bannerTone] : 'bg-rose-600 text-white'
                  }`}
                >
                  {lastResult.status === 'VALID' ? (
                    lastResult.scanType === 'CHECK_IN' ? (
                      <LogIn className="w-8 h-8 shrink-0 text-white" />
                    ) : (
                      <LogOut className="w-8 h-8 shrink-0 text-white" />
                    )
                  ) : bannerTone === 'amber' ? (
                    <AlertTriangle className="w-8 h-8 shrink-0 text-slate-950" />
                  ) : (
                    <ShieldAlert className="w-8 h-8 shrink-0 text-white" />
                  )}
                  <div>
                    <h2 className="text-base font-black tracking-wide leading-tight uppercase">
                      {bannerTitle}
                    </h2>
                    <p className={`text-xs font-semibold leading-tight mt-0.5 ${bannerTone === 'amber' ? 'text-slate-950 opacity-90' : 'text-white opacity-95'}`}>
                      {lastResult.message.startsWith(`${bannerTitle} — `)
                        ? lastResult.message.slice(bannerTitle.length + 3)
                        : lastResult.message}
                    </p>
                  </div>
                </div>

                {/* Scanned Employee Profile details */}
                {lastResult.employee ? (
                  <div className="bg-slate-50 dark:bg-[#0d0f12] rounded-xl p-4 border border-slate-200 dark:border-[#222730] flex items-center space-x-4 transition-colors">
                    {/* Avatar */}
                    <div className="w-16 h-16 rounded-full overflow-hidden shrink-0 border-2 border-orange-500 bg-white dark:bg-[#16191e]">
                      {lastResult.employee.photo_url ? (
                        <img
                          src={lastResult.employee.photo_url}
                          alt={lastResult.employee.full_name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-sm font-black text-orange-500">
                          {getInitials(lastResult.employee.full_name)}
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center space-x-2">
                        <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {lastResult.employee.full_name}
                        </span>
                        <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-orange-100 text-orange-800 border border-orange-300 dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-500/30">
                          {lastResult.employee.employee_code}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 font-semibold truncate mt-0.5">
                        {lastResult.employee.role}
                      </p>
                      <div className="flex items-center gap-2 mt-2">
                        <span className="text-[10px] px-2 py-0.5 rounded bg-white dark:bg-[#16191e] border border-slate-200 dark:border-[#222730] text-slate-700 dark:text-slate-300">
                          {lastResult.employee.department}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 bg-slate-50 dark:bg-[#0d0f12] rounded-xl border border-slate-200 dark:border-[#222730] text-xs text-slate-600 dark:text-slate-400 font-mono">
                    Scanned Badge: <span className="text-slate-900 dark:text-white font-bold">{lastResult.scannedCode}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-12 text-center text-slate-400 dark:text-slate-500">
                <Sparkles className="w-8 h-8 mx-auto mb-2 text-slate-400 dark:text-slate-600" />
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-400">Scanner is ready.</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-500 mt-0.5">
                  Scan badge QR code via camera or manual search.
                </p>
              </div>
            )}
          </div>

          {/* Recent Gate Activity Log */}
          <div className="bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#222730] rounded-2xl p-4 shadow-sm transition-colors">
            <div className="flex items-center justify-between pb-2 mb-3 border-b border-slate-200 dark:border-[#222730]">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-300">
                Recent Campus Activity
              </h4>
              <span className="text-[10px] font-bold text-orange-600 dark:text-orange-400">Live Feed</span>
            </div>

            <div className="space-y-2 max-h-[220px] overflow-y-auto pr-1">
              {recentLogs.slice(0, 5).map((log) => {
                const isValid = log.verification_status === 'VALID';
                const isLogin = log.scan_type === 'CHECK_IN';
                const isManual = log.gate_location?.toLowerCase().includes('manual');
                const photoUrl =
                  (log.employee_id ? employeePhotoMap.get(log.employee_id) : undefined) ||
                  employeePhotoMap.get(log.employee_code.trim().toUpperCase());
                return (
                  <div
                    key={log.id}
                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 hover:bg-slate-100 dark:bg-[#0d0f12] dark:border-[#222730] dark:hover:bg-[#12151b] flex items-center justify-between gap-2 text-xs transition-colors"
                  >
                    <div className="flex items-center space-x-2.5 min-w-0">
                      {photoUrl ? (
                        <div className="relative w-8 h-8 rounded-full overflow-hidden shrink-0 border border-slate-300 dark:border-[#323946] bg-slate-200 dark:bg-[#16191e]">
                          <img
                            src={photoUrl}
                            alt={log.employee_name}
                            width={32}
                            height={32}
                            loading="lazy"
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              (e.target as HTMLElement).style.display = 'none';
                            }}
                          />
                        </div>
                      ) : (
                        <div
                          className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-black shrink-0 border ${
                            isValid
                              ? isLogin
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950/60 dark:border-emerald-700/50 dark:text-emerald-300'
                                : 'bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-950/60 dark:border-blue-700/50 dark:text-blue-300'
                              : 'bg-rose-50 border-rose-200 text-rose-700 dark:bg-rose-950/60 dark:border-rose-700/50 dark:text-rose-300'
                          }`}
                        >
                          {getInitials(log.employee_name)}
                        </div>
                      )}
                      <div className="truncate">
                        <div className="font-bold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                          <span className="truncate">{log.employee_name}</span>
                          {isManual && (
                            <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700/50 shrink-0">
                              Manual
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                          {log.employee_code}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded text-[9px] font-black border tracking-wider ${
                          isLogin
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-500/40'
                            : 'bg-blue-50 text-blue-700 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-500/40'
                        }`}
                      >
                        {isLogin ? 'LOGIN' : 'LOGOUT'}
                      </span>
                      <div className="text-[9px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                        {new Date(log.scanned_at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}

              {recentLogs.length === 0 && (
                <div className="py-6 text-center text-xs text-slate-500">No attendance activity recorded yet.</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
