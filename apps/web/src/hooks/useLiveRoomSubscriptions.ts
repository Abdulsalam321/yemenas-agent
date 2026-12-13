'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useRealtime } from '../components/RealtimeProvider';

/**
 * Automatically subscribes the active Socket.IO connection to a dynamic set of
 * real-time rooms (e.g., `post:{id}`, `reel:{id}`) so reactions, comments, replies,
 * comment reactions, edits, and shares update live without refreshing the page.
 *
 * Diffs joins/leaves incrementally and cleans up cleanly on unmount.
 * Relies on reference-counted rooms in `RealtimeClientManager` so shared rooms
 * across panels never prematurely unsubscribe each other.
 */
export function useLiveRoomSubscriptions(rooms: readonly string[], maxRooms = 35): void {
  const { joinRoom, leaveRoom } = useRealtime();
  const activeRoomsRef = useRef<Set<string>>(new Set());

  const desiredRoomsKey = useMemo(() => {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const r of rooms) {
      if (!r || seen.has(r)) continue;
      seen.add(r);
      unique.push(r);
      if (unique.length >= maxRooms) break;
    }
    return unique.join('|');
  }, [rooms, maxRooms]);

  useEffect(() => {
    const desired = new Set(desiredRoomsKey ? desiredRoomsKey.split('|') : []);
    const active = activeRoomsRef.current;

    // Join newly visible rooms
    for (const room of desired) {
      if (!active.has(room)) {
        active.add(room);
        void joinRoom(room);
      }
    }

    // Leave rooms that are no longer visible
    for (const room of Array.from(active)) {
      if (!desired.has(room)) {
        active.delete(room);
        void leaveRoom(room);
      }
    }
  }, [desiredRoomsKey, joinRoom, leaveRoom]);

  // Final cleanup strictly on unmount
  useEffect(() => {
    const active = activeRoomsRef.current;
    return () => {
      for (const room of Array.from(active)) {
        void leaveRoom(room);
      }
      active.clear();
    };
  }, [leaveRoom]);
}
