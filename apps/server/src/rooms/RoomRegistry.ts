import { randomInt } from 'node:crypto';
import type { RoomConfig } from '@dada-mistri/shared';
import { GameRoom } from './GameRoom.js';

export const ROOM_CODE_LENGTH = 6;
/** No 0/O or 1/I/L, so codes survive being read out loud. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 500;
/** A lobby nobody has touched for this long is closed. */
export const STALE_LOBBY_MS = 60 * 60_000;

export class RoomRegistry {
  private readonly rooms = new Map<string, GameRoom>();

  get size(): number {
    return this.rooms.size;
  }

  /** Returns null when the server is full. */
  create(config?: Partial<RoomConfig>): GameRoom | null {
    if (this.rooms.size >= MAX_ROOMS) return null;
    let code: string;
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    } while (this.rooms.has(code));
    const room = new GameRoom(code, config);
    this.rooms.set(code, room);
    return room;
  }

  find(code: string): GameRoom | undefined {
    return this.rooms.get(code.trim().toUpperCase());
  }

  remove(room: GameRoom): void {
    room.dispose();
    this.rooms.delete(room.code);
  }

  /** Removes empty rooms and abandoned lobbies. Returns the rooms that still had people in them. */
  cleanup(nowMs = Date.now()): GameRoom[] {
    const abandoned: GameRoom[] = [];
    for (const room of this.rooms.values()) {
      const isStale = room.phase === 'lobby' && nowMs - room.lastActivityMs >= STALE_LOBBY_MS;
      if (room.connectedCount > 0 && !isStale) continue;
      if (room.connectedCount > 0) abandoned.push(room);
      this.remove(room);
    }
    return abandoned;
  }

  dispose(): void {
    for (const room of [...this.rooms.values()]) this.remove(room);
  }
}
