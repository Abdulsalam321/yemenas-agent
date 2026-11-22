import { Injectable, OnModuleDestroy } from '@nestjs/common';

export const DEFAULT_OFFLINE_GRACE_MS = 20_000;
export const PRESENCE_HEARTBEAT_INTERVAL_MS = 30_000;

export interface PresenceRegisterResult {
  becameOnline: boolean;
  cancelledGrace: boolean;
  socketCount: number;
}

/**
 * In-memory multi-tab socket presence registry (Stage 1: zero Redis, zero DB queries on heartbeats).
 *
 * Guarantees:
 *  - Reference-counts all active authenticated sockets per `userId`.
 *  - Tracks per-socket heartbeat timestamps in O(1) memory without touching PostgreSQL.
 *  - Coordinates the 20-second offline grace period on last-socket disconnect to eliminate
 *    false online/offline flicker during page reloads or network switches.
 *  - Exposes `getConnectedUserIds()` so `feed.new_available` targets ONLY currently connected
 *    eligible users after ReBAC verification.
 */
@Injectable()
export class PresenceRegistryService implements OnModuleDestroy {
  private readonly userSockets = new Map<string, Map<string, number>>();
  private readonly offlineGraceTimers = new Map<string, NodeJS.Timeout>();
  private offlineGraceMs = DEFAULT_OFFLINE_GRACE_MS;

  /** Override grace period duration (primarily for deterministic automated tests). */
  setOfflineGraceMs(ms: number): void {
    this.offlineGraceMs = Math.max(10, ms);
  }

  getOfflineGraceMs(): number {
    return this.offlineGraceMs;
  }

  registerSocket(userId: string, socketId: string): PresenceRegisterResult {
    let sockets = this.userSockets.get(userId);
    if (!sockets) {
      sockets = new Map<string, number>();
      this.userSockets.set(userId, sockets);
    }
    const prevCount = sockets.size;
    sockets.set(socketId, Date.now());

    const pendingGrace = this.offlineGraceTimers.get(userId);
    let cancelledGrace = false;
    if (pendingGrace) {
      clearTimeout(pendingGrace);
      this.offlineGraceTimers.delete(userId);
      cancelledGrace = true;
    }

    const becameOnline = prevCount === 0 && !cancelledGrace;
    return { becameOnline, cancelledGrace, socketCount: sockets.size };
  }

  /**
   * Pure in-memory 30s heartbeat handler — ZERO database queries!
   */
  recordHeartbeat(userId: string, socketId: string): number {
    const now = Date.now();
    let sockets = this.userSockets.get(userId);
    if (!sockets) {
      sockets = new Map<string, number>();
      this.userSockets.set(userId, sockets);
    }
    sockets.set(socketId, now);
    return now;
  }

  getLastHeartbeat(userId: string, socketId: string): number | null {
    return this.userSockets.get(userId)?.get(socketId) ?? null;
  }

  unregisterSocket(
    userId: string,
    socketId: string,
    onOfflineConfirmed: (uid: string) => void | Promise<void>,
  ): { remainingSockets: number; graceScheduled: boolean } {
    const sockets = this.userSockets.get(userId);
    if (!sockets) {
      return { remainingSockets: 0, graceScheduled: false };
    }

    sockets.delete(socketId);
    if (sockets.size > 0) {
      return { remainingSockets: sockets.size, graceScheduled: false };
    }

    // Last tab/socket closed: hold online state during the 20s grace window
    const existing = this.offlineGraceTimers.get(userId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.offlineGraceTimers.delete(userId);
      const current = this.userSockets.get(userId);
      if (!current || current.size === 0) {
        this.userSockets.delete(userId);
        void Promise.resolve(onOfflineConfirmed(userId)).catch(() => undefined);
      }
    }, this.offlineGraceMs);
    timer.unref?.();
    this.offlineGraceTimers.set(userId, timer);

    return { remainingSockets: 0, graceScheduled: true };
  }

  /** True when the user has >= 1 currently open authenticated socket. */
  hasActiveSocket(userId: string): boolean {
    const sockets = this.userSockets.get(userId);
    return Boolean(sockets && sockets.size > 0);
  }

  /** True when the user has an active socket OR is within their disconnect grace window. */
  isEffectivelyOnline(userId: string): boolean {
    return this.hasActiveSocket(userId) || this.offlineGraceTimers.has(userId);
  }

  getSocketCount(userId: string): number {
    return this.userSockets.get(userId)?.size ?? 0;
  }

  /** Returns all userIds with at least one currently connected WebSocket. */
  getConnectedUserIds(): string[] {
    const out: string[] = [];
    for (const [uid, sockets] of this.userSockets.entries()) {
      if (sockets.size > 0) out.push(uid);
    }
    return out;
  }

  onModuleDestroy(): void {
    for (const timer of this.offlineGraceTimers.values()) {
      clearTimeout(timer);
    }
    this.offlineGraceTimers.clear();
    this.userSockets.clear();
  }
}
