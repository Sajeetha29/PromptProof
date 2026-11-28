import type { Server as SocketIOServer } from 'socket.io';
import { db } from './db';
import type { DriveRealtimeEvent } from '../src/lib/types';

/**
 * Thin real-time fan-out layer.
 *
 * Rooms:
 *   org:<orgId>     every evaluator/admin socket belonging to that organization
 *   platform        platform administrators (see every organization)
 *   session:<id>    the candidate owning the session (+ authorised evaluators)
 *   public          anonymous landing-page visitors (aggregate stats only)
 */
let ioRef: SocketIOServer | null = null;

export function bindRealtime(io: SocketIOServer): void {
  ioRef = io;
}

function emitToOrg(orgId: string | null | undefined, event: string, payload: unknown): void {
  if (!ioRef) return;
  if (orgId) ioRef.to(`org:${orgId}`).emit(event, payload);
  ioRef.to('platform').emit(event, payload);
}

function orgIdForDrive(driveId: string): string | null {
  const row = db.prepare('SELECT org_id FROM placement_drives WHERE id = ?').get(driveId) as
    | { org_id: string }
    | undefined;
  return row?.org_id ?? null;
}

export function orgIdForSession(sessionId: string): string | null {
  const row = db
    .prepare(
      `SELECT pd.org_id FROM drive_invites di
       JOIN placement_drives pd ON pd.id = di.drive_id
       WHERE di.session_id = ?`
    )
    .get(sessionId) as { org_id: string } | undefined;
  return row?.org_id ?? null;
}

export function emitDriveEvent(
  driveId: string,
  payload: Omit<DriveRealtimeEvent, 'drive_id' | 'at'>
): void {
  if (!ioRef) return;
  const event: DriveRealtimeEvent = { drive_id: driveId, at: new Date().toISOString(), ...payload };
  emitToOrg(orgIdForDrive(driveId), 'drive:event', event);
}

/** Notify evaluator dashboards that the cohort (scores / overrides / new sessions) changed. */
export function emitCohortChanged(sessionId: string, reason: string): void {
  if (!ioRef) return;
  emitToOrg(orgIdForSession(sessionId), 'cohort:changed', {
    session_id: sessionId,
    reason,
    at: new Date().toISOString(),
  });
}

/** Notify evaluators that a new audit-log entry exists for their organization. */
export function emitAuditChanged(orgId: string | null): void {
  emitToOrg(orgId, 'audit:changed', { at: new Date().toISOString() });
}

/** Landing page aggregates changed (new completed assessment). Debounced to avoid floods. */
let publicStatsTimer: NodeJS.Timeout | null = null;
export function emitPublicStatsChanged(): void {
  if (!ioRef || publicStatsTimer) return;
  publicStatsTimer = setTimeout(() => {
    publicStatsTimer = null;
    ioRef?.to('public').emit('platform:stats-changed', { at: new Date().toISOString() });
  }, 1500);
}

export function emitToSession(sessionId: string, event: string, payload: unknown): void {
  ioRef?.to(`session:${sessionId}`).emit(event, payload);
}
