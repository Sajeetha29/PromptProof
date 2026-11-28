import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Mail,
  Plus,
  QrCode,
  Send,
  ShieldAlert,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { formatScheduleWindow } from '../lib/placement';
import { useDebouncedCallback, useSocketConnected, useSocketEvent } from '../lib/socket';
import { ScorecardView } from './ScorecardView';
import type {
  CodeVersion,
  CommsConfigStatus,
  DriveRealtimeEvent,
  DriveCandidateRow,
  DriveMetrics,
  ExecutionRecord,
  IntegrityEvent,
  OutboxMessage,
  PlacementDrive,
  Scorecard,
  Turn,
} from '../lib/types';

interface DriveDetailResponse {
  drive: PlacementDrive;
  candidates: DriveCandidateRow[];
  metrics: DriveMetrics;
  outbox: OutboxMessage[];
  comms: CommsConfigStatus;
}

interface ScorecardBundle {
  scorecard: Scorecard;
  turns: Turn[];
  code_versions: CodeVersion[];
  executions: ExecutionRecord[];
  integrity_events: IntegrityEvent[];
  gold_path: { turns: number; tokens: number };
}

// Format example only (example.com is a reserved domain, so nothing is ever delivered).
const SAMPLE_ROSTER_CSV = `Name, Email, Phone
Jordan Lee, jordan.lee@example.com, +14155550101
Sam Patel, sam.patel@example.com, +14155550102`;

const DELIVERY_BADGE: Record<string, string> = {
  delivered: 'text-emerald-700 dark:text-emerald-400',
  opened: 'text-emerald-700 dark:text-emerald-400',
  clicked: 'text-emerald-700 dark:text-emerald-400',
  sent: 'text-sky-700 dark:text-sky-400',
  accepted: 'text-sky-700 dark:text-sky-400',
  queued: 'text-slate-600 dark:text-slate-400',
  delivery_delayed: 'text-amber-700 dark:text-amber-400',
  not_configured: 'text-amber-700 dark:text-amber-400',
  bounced: 'text-red-700 dark:text-red-400',
  complained: 'text-red-700 dark:text-red-400',
  failed: 'text-red-700 dark:text-red-400',
  undelivered: 'text-red-700 dark:text-red-400',
};

function deliveryBadgeClass(status: string): string {
  return DELIVERY_BADGE[status.split(':')[0]] || 'text-slate-600 dark:text-slate-400';
}

function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PlacementDrives() {
  const { apiFetch, token, challenges, fetchChallenges, user } = useAppStore();

  const [drives, setDrives] = useState<PlacementDrive[]>([]);
  const [selectedDriveId, setSelectedDriveId] = useState<string>('');
  const [detail, setDetail] = useState<DriveDetailResponse | null>(null);
  const [comms, setComms] = useState<CommsConfigStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  // Sub-tabs inside a drive: performance dashboard vs communication outbox
  const [activeTab, setActiveTab] = useState<'candidates' | 'outbox'>('candidates');

  // Create new placement drive form
  const [createOpen, setCreateOpen] = useState(false);
  const [newDriveName, setNewDriveName] = useState('');
  const [newDriveDesc, setNewDriveDesc] = useState('');
  const [newDriveFrom, setNewDriveFrom] = useState('');
  const [newDriveUntil, setNewDriveUntil] = useState('');
  const [newDriveChallenges, setNewDriveChallenges] = useState<string[]>([]);
  const [creatingDrive, setCreatingDrive] = useState(false);

  // Edit schedule on selected drive
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [editFrom, setEditFrom] = useState('');
  const [editUntil, setEditUntil] = useState('');
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Bulk candidate upload form (supports Excel .xlsx and CSV)
  const [csvText, setCsvText] = useState('');
  const [excelUpload, setExcelUpload] = useState<{ name: string; base64: string } | null>(null);
  const [autoDispatch, setAutoDispatch] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dispatchingAll, setDispatchingAll] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Filtering
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'invited' | 'started' | 'completed'>('all');

  // Modals: QR viewer, Status Email sender, Full Evidence Scorecard drill-down
  const [qrCandidate, setQrCandidate] = useState<DriveCandidateRow | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [emailTarget, setEmailTarget] = useState<DriveCandidateRow | null>(null);
  const [emailSubject, setEmailSubject] = useState('Assessment Status Update');
  const [emailMessage, setEmailMessage] = useState('');
  const [emailAlsoSms, setEmailAlsoSms] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);

  const [selectedScorecard, setSelectedScorecard] = useState<ScorecardBundle | null>(null);
  const [loadingScorecard, setLoadingScorecard] = useState(false);

  const loadDrives = async (selectId?: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ drives: PlacementDrive[]; comms: CommsConfigStatus }>('/api/drives');
      setDrives(res.drives);
      setComms(res.comms);
      const nextId = selectId || selectedDriveId || res.drives[0]?.id || '';
      setSelectedDriveId(nextId);
      if (nextId) {
        const dRes = await apiFetch<DriveDetailResponse>(`/api/drives/${nextId}`);
        setDetail(dRes);
        setComms(dRes.comms);
      } else {
        setDetail(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load placement drives.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (challenges.length === 0) {
      fetchChallenges().catch(() => {});
    }
    loadDrives();
  }, []);

  // ---- Realtime: invites started/completed, delivery webhooks, new uploads ----
  const liveConnected = useSocketConnected();
  const selectedDriveRef = useRef(selectedDriveId);
  selectedDriveRef.current = selectedDriveId;
  const [lastLiveEventAt, setLastLiveEventAt] = useState<string | null>(null);

  const refreshSelectedDriveSilently = useDebouncedCallback(async () => {
    const id = selectedDriveRef.current;
    if (!id) return;
    try {
      const [list, dRes] = await Promise.all([
        apiFetch<{ drives: PlacementDrive[]; comms: CommsConfigStatus }>('/api/drives'),
        apiFetch<DriveDetailResponse>(`/api/drives/${id}`),
      ]);
      setDrives(list.drives);
      if (selectedDriveRef.current === id) {
        setDetail(dRes);
        setComms(dRes.comms);
      }
    } catch {
      // transient; the next event or manual refresh will catch up
    }
  }, 500);

  const refreshDriveListSilently = useDebouncedCallback(async () => {
    try {
      const list = await apiFetch<{ drives: PlacementDrive[] }>('/api/drives');
      setDrives(list.drives);
    } catch {
      /* ignore */
    }
  }, 1000);

  useSocketEvent<DriveRealtimeEvent>('drive:event', (evt) => {
    setLastLiveEventAt(evt.at);
    if (evt.drive_id === selectedDriveRef.current) {
      refreshSelectedDriveSilently();
    } else {
      refreshDriveListSilently();
    }
  });

  useEffect(() => {
    if (challenges.length > 0 && newDriveChallenges.length === 0) {
      setNewDriveChallenges(challenges.map((c) => c.id));
    }
  }, [challenges]);

  const handleSelectDrive = async (driveId: string) => {
    setSelectedDriveId(driveId);
    setActionBanner(null);
    try {
      const dRes = await apiFetch<DriveDetailResponse>(`/api/drives/${driveId}`);
      setDetail(dRes);
      setComms(dRes.comms);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load drive details.');
    }
  };

  const handleCreateDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDriveName.trim() || newDriveChallenges.length === 0) return;
    setCreatingDrive(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ drive: PlacementDrive }>('/api/drives', {
        method: 'POST',
        body: JSON.stringify({
          name: newDriveName.trim(),
          description: newDriveDesc.trim(),
          challenge_ids: newDriveChallenges,
          active_from: newDriveFrom ? new Date(newDriveFrom).toISOString() : null,
          active_until: newDriveUntil ? new Date(newDriveUntil).toISOString() : null,
        }),
      });
      setNewDriveName('');
      setNewDriveDesc('');
      setNewDriveFrom('');
      setNewDriveUntil('');
      setCreateOpen(false);
      setActionBanner(`Created placement drive "${res.drive.name}". Upload an Excel or CSV roster below to assign random problems and unique access codes.`);
      await loadDrives(res.drive.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create placement drive.');
    } finally {
      setCreatingDrive(false);
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDriveId) return;
    setSavingSchedule(true);
    setErrorMsg(null);
    try {
      await apiFetch(`/api/drives/${selectedDriveId}/schedule`, {
        method: 'PATCH',
        body: JSON.stringify({
          active_from: editFrom ? new Date(editFrom).toISOString() : null,
          active_until: editUntil ? new Date(editUntil).toISOString() : null,
        }),
      });
      setEditingSchedule(false);
      setActionBanner('Updated access code active window for this placement drive.');
      await loadDrives(selectedDriveId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update drive schedule.');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleDownloadTemplate = async () => {
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/drives/template.xlsx', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error(`Template download failed (${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'promptproof-candidates-template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to download Excel template.');
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isExcel = /\.xlsx$/i.test(file.name);
    const reader = new FileReader();
    if (isExcel) {
      reader.onload = () => {
        const result = String(reader.result || '');
        setExcelUpload({ name: file.name, base64: result });
        setCsvText('');
      };
      reader.readAsDataURL(file);
    } else {
      reader.onload = () => {
        setCsvText(String(reader.result || ''));
        setExcelUpload(null);
      };
      reader.readAsText(file);
    }
    e.target.value = '';
  };

  const handleUploadCandidates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDriveId || (!excelUpload && !csvText.trim())) return;
    setUploading(true);
    setErrorMsg(null);
    setActionBanner(null);
    try {
      const res = await apiFetch<{
        added_count: number;
        dispatched_count: number;
        dispatch_mode?: 'background';
        skipped: Array<{ line: number; reason: string }>;
      }>(`/api/drives/${selectedDriveId}/candidates`, {
        method: 'POST',
        body: JSON.stringify(
          excelUpload
            ? {
                excel_base64: excelUpload.base64,
                auto_dispatch: autoDispatch,
              }
            : {
                csv_text: csvText,
                auto_dispatch: autoDispatch,
              }
        ),
      });
      setCsvText('');
      setExcelUpload(null);
      const skipNote = res.skipped.length > 0 ? ` (${res.skipped.length} invalid/duplicate row(s) skipped)` : '';
      setActionBanner(
        `Assigned random challenges + unique access codes to ${res.added_count} candidate(s). ${res.dispatched_count} invite(s) queued for delivery; statuses update live below.${skipNote}`
      );
      await loadDrives(selectedDriveId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Candidate upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDispatchInvites = async (inviteIds?: string[]) => {
    if (!selectedDriveId) return;
    setDispatchingAll(true);
    setErrorMsg(null);
    setActionBanner(null);
    try {
      const res = await apiFetch<{ dispatched_count: number; message?: string }>(
        `/api/drives/${selectedDriveId}/dispatch`,
        {
          method: 'POST',
          body: JSON.stringify(inviteIds ? { invite_ids: inviteIds } : {}),
        }
      );
      setActionBanner(
        res.dispatched_count > 0
          ? `Queued ${res.dispatched_count} invite(s) with QR & access codes. Delivery status updates live in the table and Communication Outbox.`
          : res.message || 'All invites have already been sent.'
      );
      await handleSelectDrive(selectedDriveId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Dispatch failed.');
    } finally {
      setDispatchingAll(false);
    }
  };

  const handleSendStatusEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDriveId || !emailTarget) return;
    setSendingEmail(true);
    setErrorMsg(null);
    try {
      await apiFetch(`/api/drives/${selectedDriveId}/status-email`, {
        method: 'POST',
        body: JSON.stringify({
          invite_id: emailTarget.id,
          subject: emailSubject,
          message: emailMessage,
          send_sms: emailAlsoSms,
        }),
      });
      setActionBanner(`Status update email sent to ${emailTarget.candidate_name} (${emailTarget.candidate_email}).`);
      setEmailTarget(null);
      setEmailMessage('');
      await handleSelectDrive(selectedDriveId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send status email.');
    } finally {
      setSendingEmail(false);
    }
  };

  const handleInspectScorecard = async (sessionId: string) => {
    setLoadingScorecard(true);
    setErrorMsg(null);
    try {
      const bundle = await apiFetch<ScorecardBundle>(`/api/sessions/${sessionId}/scorecard`);
      setSelectedScorecard(bundle);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load candidate scorecard.');
    } finally {
      setLoadingScorecard(false);
    }
  };

  const filteredCandidates = useMemo(() => {
    if (!detail) return [];
    const q = searchQuery.trim().toLowerCase();
    return detail.candidates.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.candidate_name.toLowerCase().includes(q) ||
        c.candidate_email.toLowerCase().includes(q) ||
        c.access_code.toLowerCase().includes(q) ||
        c.assigned_challenge_title.toLowerCase().includes(q)
      );
    });
  }, [detail, searchQuery, statusFilter]);

  if (selectedScorecard) {
    return (
      <ScorecardView
        scorecard={selectedScorecard.scorecard}
        turns={selectedScorecard.turns}
        codeVersions={selectedScorecard.code_versions}
        executions={selectedScorecard.executions}
        integrityEvents={selectedScorecard.integrity_events}
        goldPath={selectedScorecard.gold_path}
        viewerRole={user?.role || 'evaluator'}
        onBack={() => setSelectedScorecard(null)}
      />
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 space-y-8">
      {/* Header Row */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs font-medium text-indigo-700 dark:text-indigo-400">
            {user?.org_name || 'Corporate Recruiting Workspace'}
            {user?.org_code ? ` · ${user.org_code}` : ''}
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Placement Drives &amp; Candidate Dispatch
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Upload candidate cohorts, randomly assign balanced coding challenges with unique QR &amp; access codes, send email (Resend) and SMS (Twilio) invites, and watch every candidate’s progress live.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {drives.length > 0 && (
            <select
              aria-label="Select Placement Drive"
              value={selectedDriveId}
              onChange={(e) => handleSelectDrive(e.target.value)}
              className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 max-w-xs"
            >
              {drives.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.metrics?.total_candidates ?? 0})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setCreateOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            New Placement Drive
          </button>
        </div>
      </div>

      {/* Email / SMS Channel Status Bar */}
      {comms && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-4 text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-white">
              Communication Channels
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Email (Resend):{' '}
              <strong className={comms.resend_configured ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                {comms.resend_configured
                  ? comms.resend_webhook_configured
                    ? 'Live · delivery tracking on'
                    : 'Live · add webhook for delivery tracking'
                  : comms.smtp_configured
                    ? 'Off (using SMTP)'
                    : 'Not configured'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              SMS (Twilio):{' '}
              <strong className={comms.twilio_sms_configured ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-300'}>
                {comms.twilio_sms_configured
                  ? comms.twilio_status_callbacks
                    ? 'Live · delivery tracking on'
                    : 'Live'
                  : 'Optional · not configured'}
              </strong>
            </span>
            {comms.smtp_configured && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  SMTP fallback: <strong className="text-emerald-700 dark:text-emerald-400">Ready</strong>
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 font-medium ${liveConnected ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500'}`}
              title={lastLiveEventAt ? `Last live update ${new Date(lastLiveEventAt).toLocaleTimeString()}` : 'Waiting for live updates'}
            >
              <span className={`h-2 w-2 rounded-full ${liveConnected ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
              {liveConnected ? 'Live' : 'Reconnecting…'}
            </span>
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              Sender: {comms.email_from}
            </span>
          </div>
        </div>
      )}

      {comms && comms.active_email_provider === 'none' && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
          No email provider is configured. Invites are recorded in the outbox but not delivered. Set RESEND_API_KEY and EMAIL_FROM on the server.
        </div>
      )}

      {errorMsg && (
        <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {actionBanner && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{actionBanner}</span>
          <button
            type="button"
            onClick={() => setActionBanner(null)}
            aria-label="Dismiss notification"
            className="text-emerald-700 dark:text-emerald-400 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Create New Placement Drive Collapsible Form */}
      {createOpen && (
        <form
          onSubmit={handleCreateDrive}
          className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-white dark:bg-slate-900 p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Create New Placement Drive
            </h2>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="drive-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Drive Name
              </label>
              <input
                id="drive-name"
                type="text"
                required
                value={newDriveName}
                onChange={(e) => setNewDriveName(e.target.value)}
                placeholder="Spring 2027 Backend Hiring Cohort"
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="drive-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Description (optional)
              </label>
              <input
                id="drive-desc"
                type="text"
                value={newDriveDesc}
                onChange={(e) => setNewDriveDesc(e.target.value)}
                placeholder="Randomized problem assignment for campus screening"
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="drive-open-at" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Access Codes Activate At (optional)
              </label>
              <input
                id="drive-open-at"
                type="datetime-local"
                value={newDriveFrom}
                onChange={(e) => setNewDriveFrom(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Leave blank to activate access codes immediately.
              </span>
            </div>
            <div>
              <label htmlFor="drive-close-at" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Access Codes Close At (optional)
              </label>
              <input
                id="drive-close-at"
                type="datetime-local"
                value={newDriveUntil}
                onChange={(e) => setNewDriveUntil(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Candidates cannot start new sessions after this time.
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Challenge Pool for Random Assignment (select 1 or more)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {challenges.map((ch) => {
                const checked = newDriveChallenges.includes(ch.id);
                return (
                  <label
                    key={ch.id}
                    className={`flex items-start gap-2 rounded-lg border p-3 text-xs cursor-pointer ${
                      checked
                        ? 'border-indigo-600 bg-indigo-50/40 dark:bg-indigo-950/20'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setNewDriveChallenges((prev) =>
                          e.target.checked ? [...prev, ch.id] : prev.filter((id) => id !== ch.id)
                        );
                      }}
                      className="mt-0.5 rounded border-slate-300 text-indigo-600"
                    />
                    <span>
                      <strong className="block text-slate-900 dark:text-slate-100">{ch.title}</strong>
                      <span className="text-slate-500 dark:text-slate-400">{ch.difficulty}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creatingDrive || newDriveChallenges.length === 0}
              className="rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {creatingDrive ? 'Creating Drive...' : 'Create Placement Drive'}
            </button>
          </div>
        </form>
      )}

      {loading && !detail ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
          Loading placement drive dashboard...
        </div>
      ) : detail ? (
        <>
          {/* Drive KPI Strip */}
          <section className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Candidates</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                {detail.metrics.total_candidates}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
                {detail.metrics.started_count} started · {detail.metrics.completed_count} completed
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Completion Rate</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                {detail.metrics.completion_rate_pct}%
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">Submitted &amp; graded</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Avg Rubric Score</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                {detail.metrics.avg_total_score !== null ? `${detail.metrics.avg_total_score}` : '—'}
                <span className="text-xs font-normal text-slate-400"> / 100</span>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">Completed cohort</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Avg Efficiency Index</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-indigo-700 dark:text-indigo-400">
                {detail.metrics.avg_efficiency_index !== null ? detail.metrics.avg_efficiency_index : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">Evaluator-only metric</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Integrity Flags</div>
              <div
                className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                  detail.metrics.flagged_integrity_count > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {detail.metrics.flagged_integrity_count}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">For evaluator review</div>
            </div>
          </section>

          {/* Active Access Code Schedule Banner & Inline Editor */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="h-9 w-9 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-center shrink-0 text-indigo-600 dark:text-indigo-400">
                  <CalendarClock className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      Access Code Schedule Window
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span
                      className={`font-semibold ${
                        detail.drive.schedule_state === 'scheduled'
                          ? 'text-indigo-700 dark:text-indigo-400'
                          : detail.drive.schedule_state === 'expired'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {detail.drive.schedule_state === 'scheduled'
                        ? 'Scheduled (Codes Locked Until Start)'
                        : detail.drive.schedule_state === 'expired'
                          ? 'Window Closed'
                          : 'Active Now'}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                    {formatScheduleWindow(detail.drive.active_from, detail.drive.active_until)}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (!editingSchedule) {
                    setEditFrom(toDateTimeLocalValue(detail.drive.active_from));
                    setEditUntil(toDateTimeLocalValue(detail.drive.active_until));
                  }
                  setEditingSchedule((v) => !v);
                }}
                className="rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {editingSchedule ? 'Cancel' : 'Edit Schedule'}
              </button>
            </div>

            {editingSchedule && (
              <form
                onSubmit={handleSaveSchedule}
                className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-3 items-end"
              >
                <div>
                  <label htmlFor="edit-open-at" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Access Codes Open At
                  </label>
                  <input
                    id="edit-open-at"
                    type="datetime-local"
                    value={editFrom}
                    onChange={(e) => setEditFrom(e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="edit-close-at" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Access Codes Close At
                  </label>
                  <input
                    id="edit-close-at"
                    type="datetime-local"
                    value={editUntil}
                    onChange={(e) => setEditUntil(e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={savingSchedule}
                    className="rounded-md bg-slate-900 dark:bg-white px-4 py-1.5 text-xs font-semibold text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50"
                  >
                    {savingSchedule ? 'Saving...' : 'Save Timing'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditFrom('');
                      setEditUntil('');
                    }}
                    className="rounded-md border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Clear Window
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* Bulk Candidate Roster Upload (Excel .xlsx or CSV) + Randomized Problem Assignment */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Upload Candidate Roster (Excel or CSV) — {detail.drive.name}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Upload an <span className="font-mono">.xlsx</span> Excel workbook or <span className="font-mono">.csv</span> file with Name, Email, Phone, and any extra columns (Department, Roll No, etc.). Each candidate gets a randomized problem and unique access code.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv,.txt"
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-indigo-300 dark:border-indigo-700 bg-indigo-50/50 dark:bg-indigo-950/30 px-3 py-1.5 text-xs font-medium text-indigo-800 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 whitespace-nowrap shrink-0"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Upload Excel (.xlsx) / CSV
                </button>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Download Excel Template
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExcelUpload(null);
                    setCsvText(SAMPLE_ROSTER_CSV);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Users className="h-3.5 w-3.5" />
                  Load Sample Batch
                </button>
              </div>
            </div>

            <form onSubmit={handleUploadCandidates} className="space-y-3">
              {excelUpload ? (
                <div className="rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/40 dark:bg-indigo-950/20 px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileSpreadsheet className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {excelUpload.name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Excel workbook ready to parse (Name, Email, Phone &amp; extra info columns)
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setExcelUpload(null)}
                    className="text-slate-500 hover:text-red-600 text-xs font-medium shrink-0"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <textarea
                  rows={4}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={'Name, Email, Phone\nAarav Sharma, aarav@university.edu, +15550101234\nMeera Nair, meera@university.edu'}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoDispatch}
                    onChange={(e) => setAutoDispatch(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  Automatically email QR code, access code &amp; active schedule window upon upload
                </label>

                <button
                  type="submit"
                  disabled={uploading || (!excelUpload && !csvText.trim())}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 dark:bg-slate-100 px-4 py-2 text-xs font-medium text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Send className="h-3.5 w-3.5" />
                  {uploading ? 'Parsing & Dispatching...' : 'Parse Roster, Assign Problems & Send Emails'}
                </button>
              </div>
            </form>

            {/* Randomized Challenge Distribution Summary */}
            {detail.metrics.challenge_distribution.length > 0 && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  Random Problem Distribution:
                </span>
                {detail.metrics.challenge_distribution.map((dist) => (
                  <span key={dist.challenge_id} className="font-mono tabular-nums">
                    {dist.title} ({dist.count})
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* Sub-tab Switcher: Candidate Performance Dashboard vs Communication Outbox */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setActiveTab('candidates')}
                className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === 'candidates'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Candidate Performance ({detail.candidates.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('outbox')}
                className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === 'outbox'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Email &amp; SMS Outbox ({detail.outbox.length})
              </button>
            </div>

            {activeTab === 'candidates' && (
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search candidate, code, or problem..."
                  className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 w-64"
                />
                <select
                  aria-label="Filter by status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                  className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="invited">Invited</option>
                  <option value="started">In Progress</option>
                  <option value="completed">Completed</option>
                </select>
                <button
                  type="button"
                  disabled={dispatchingAll}
                  onClick={() => handleDispatchInvites()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Mail className="h-3.5 w-3.5" />
                  {dispatchingAll ? 'Sending...' : 'Dispatch Pending Invites'}
                </button>
              </div>
            )}
          </div>

          {/* Candidate Performance Table */}
          {activeTab === 'candidates' ? (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-4 font-semibold">Candidate</th>
                      <th className="py-3 px-4 font-semibold">Assigned Problem</th>
                      <th className="py-3 px-4 font-semibold">Access Code &amp; QR</th>
                      <th className="py-3 px-4 font-semibold">Status</th>
                      <th className="py-3 px-4 font-semibold text-right">Score /100</th>
                      <th className="py-3 px-4 font-semibold text-right">Q / T / D</th>
                      <th className="py-3 px-4 font-semibold text-right">Efficiency</th>
                      <th className="py-3 px-4 font-semibold">Integrity</th>
                      <th className="py-3 px-4 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredCandidates.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {c.candidate_name}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {c.candidate_email}
                            {c.candidate_phone ? ` · ${c.candidate_phone}` : ''}
                          </div>
                          {c.candidate_meta && Object.keys(c.candidate_meta).length > 0 && (
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              {Object.entries(c.candidate_meta)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                          {c.assigned_challenge_title}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-400 whitespace-nowrap">
                              {c.access_code}
                            </span>
                            <button
                              type="button"
                              onClick={() => setQrCandidate(c)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 underline whitespace-nowrap"
                            >
                              <QrCode className="h-3 w-3" />
                              QR
                            </button>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`font-medium capitalize ${
                              c.status === 'completed'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : c.status === 'started'
                                  ? 'text-indigo-700 dark:text-indigo-400'
                                  : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {c.status}
                          </span>
                          <div className={`text-[11px] font-mono ${deliveryBadgeClass(c.email_delivery_status)}`}>
                            {c.email_delivery_status}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {c.total_score !== null ? c.total_score : '—'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {c.total_score !== null
                            ? `${c.prompt_quality_score ?? 0} / ${c.test_cases_score ?? 0} / ${c.debug_cases_score ?? 0}`
                            : '—'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {c.efficiency_index !== null ? (
                            <div>
                              <span className="font-semibold text-indigo-700 dark:text-indigo-400">
                                {c.efficiency_index}
                              </span>
                              <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                                -{c.token_savings_pct ?? 0}% tok
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          {c.integrity_risk_level ? (
                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                c.integrity_risk_level === 'Review Recommended'
                                  ? 'text-red-600 dark:text-red-400'
                                  : c.integrity_risk_level === 'Elevated'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {c.integrity_risk_level !== 'Low' && (
                                <ShieldAlert className="h-3.5 w-3.5" />
                              )}
                              {c.integrity_risk_level}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEmailTarget(c);
                                setEmailSubject(
                                  c.status === 'completed'
                                    ? 'Next Steps — Assessment Received'
                                    : 'Reminder: Complete Your PromptProof Assessment'
                                );
                                setEmailMessage(
                                  c.status === 'completed'
                                    ? 'Thank you for completing your technical assessment. Our engineering team is reviewing your submission and will follow up shortly.'
                                    : `This is a friendly reminder to complete your assigned assessment (${c.assigned_challenge_title}) using your access code ${c.access_code}.`
                                );
                              }}
                              className="text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 font-medium whitespace-nowrap"
                            >
                              Email
                            </button>
                            {c.session_id && c.status === 'completed' && (
                              <button
                                type="button"
                                disabled={loadingScorecard}
                                onClick={() => handleInspectScorecard(c.session_id!)}
                                className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-400 hover:underline font-medium whitespace-nowrap"
                              >
                                Scorecard
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filteredCandidates.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-10 text-center text-slate-500">
                          No candidates match your current filter. Upload a CSV roster above to assign problems and QR codes.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
            /* Communication Outbox Table */
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
              {detail.outbox.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No emails or SMS messages have been dispatched for this drive yet. Upload candidates or click &ldquo;Dispatch Pending Invites&rdquo; above.
                </div>
              ) : (
                detail.outbox.map((msg) => (
                  <div key={msg.id} className="p-5 flex flex-col md:flex-row md:items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {msg.subject}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="font-mono text-indigo-700 dark:text-indigo-400">
                          {msg.channel}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className={`font-mono ${deliveryBadgeClass(msg.delivery_status)}`}>
                          {msg.delivery_status}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        To: {msg.recipient_email}
                        {msg.recipient_phone ? ` · SMS: ${msg.recipient_phone}` : ''} ·{' '}
                        {new Date(msg.created_at).toLocaleString()}
                      </div>
                      <pre className="mt-2 rounded-md bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 font-mono text-[11px] whitespace-pre-wrap text-slate-700 dark:text-slate-300">
                        {msg.body_text}
                      </pre>
                    </div>
                    {msg.qr_data_url && (
                      <div className="shrink-0 flex flex-col items-center gap-1">
                        <img
                          src={msg.qr_data_url}
                          alt={`QR code for ${msg.recipient_email}`}
                          className="h-28 w-28 rounded-lg border border-slate-200 dark:border-slate-800 bg-white p-1"
                        />
                        <span className="text-[10px] font-mono text-slate-500">Embedded Email QR</span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </section>
          )}
        </>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            No placement drives created yet for your organization.
          </p>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Create Your First Placement Drive
          </button>
        </div>
      )}

      {/* QR Code & Access Code Modal */}
      {qrCandidate && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Candidate QR Code and Access Link"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {qrCandidate.candidate_name}
                </h2>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {qrCandidate.candidate_email} · {qrCandidate.assigned_challenge_title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrCandidate(null)}
                aria-label="Close QR modal"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-col items-center gap-3 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
              {qrCandidate.qr_data_url && (
                <img
                  src={qrCandidate.qr_data_url}
                  alt={`Assessment QR code for ${qrCandidate.candidate_name}`}
                  className="h-52 w-52 rounded-lg border border-slate-200 bg-white p-2"
                />
              )}
              <div className="font-mono text-xl font-bold tracking-widest text-indigo-700 dark:text-indigo-400">
                {qrCandidate.access_code}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 px-4 text-center break-all">
                {qrCandidate.access_url}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(qrCandidate.access_url).catch(() => {});
                  setCopiedCode(qrCandidate.access_code);
                  setTimeout(() => setCopiedCode(null), 2000);
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {copiedCode === qrCandidate.access_code ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedCode === qrCandidate.access_code ? 'Link Copied' : 'Copy Access Link'}
              </button>

              {qrCandidate.qr_data_url && (
                <a
                  href={qrCandidate.qr_data_url}
                  download={`promptproof-${qrCandidate.access_code}.png`}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download QR
                </a>
              )}

              <button
                type="button"
                disabled={dispatchingAll}
                onClick={async () => {
                  await handleDispatchInvites([qrCandidate.id]);
                  setQrCandidate(null);
                }}
                className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 py-2.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Mail className="h-3.5 w-3.5" />
                Re-send Invite (Email / SMS)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Send Status Update Email Modal */}
      {emailTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Send Candidate Status Update Email"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <form
            onSubmit={handleSendStatusEmail}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Send Status Update
                </h2>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  To: {emailTarget.candidate_name} ({emailTarget.candidate_email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEmailTarget(null)}
                aria-label="Close email modal"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label htmlFor="status-email-subject" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Subject
              </label>
              <input
                id="status-email-subject"
                type="text"
                required
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="status-email-body" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Message
              </label>
              <textarea
                id="status-email-body"
                rows={4}
                required
                value={emailMessage}
                onChange={(e) => setEmailMessage(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            {emailTarget.candidate_phone && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={emailAlsoSms}
                  onChange={(e) => setEmailAlsoSms(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                Also send a short SMS (Twilio) to {emailTarget.candidate_phone}
              </label>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEmailTarget(null)}
                className="rounded-md border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingEmail}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {sendingEmail ? 'Sending...' : 'Send Update'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
