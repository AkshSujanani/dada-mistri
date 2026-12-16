import {
  PROTOCOL_VERSION,
  type ClientToServerMessage, type RoomConfig, type ServerToClientEvent,
} from '@dada-mistri/shared';

export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'closed';
type EventType = ServerToClientEvent['type'];
export type EventOf<T extends EventType> = Extract<ServerToClientEvent, { type: T }>;

const PING_INTERVAL_MS = 2000;
const CONNECT_TIMEOUT_MS = 8000;

/** `VITE_WS_URL` if set, otherwise the host that served the page (proxied to the server in dev). */
export function resolveServerUrl(
  configured: string | undefined = import.meta.env?.VITE_WS_URL,
  page: Pick<Location, 'protocol' | 'host'> = location,
): string {
  if (configured) return configured;
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}/ws`;
}

/** Parses one server frame, or returns null for anything without a string `type`. */
export function parseServerEvent(text: string): ServerToClientEvent | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    return typeof (value as { type?: unknown }).type === 'string' ? value as ServerToClientEvent : null;
  } catch {
    return null;
  }
}

/** The WebSocket to the authoritative server: typed sends, typed events and ping tracking. */
export class NetworkClient {
  status: ConnectionStatus = 'idle';
  /** Smoothed round trip, or null before the first pong. */
  pingMs: number | null = null;
  onStatus: ((status: ConnectionStatus) => void) | null = null;

  private socket: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly handlers = new Map<EventType, Set<(event: never) => void>>();

  constructor(private readonly url: string = resolveServerUrl()) {}

  /** Resolves once the socket is open. Safe to call again after it was closed. */
  connect(): Promise<void> {
    if (this.status === 'open') return Promise.resolve();
    this.close();
    this.setStatus('connecting');
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url);
      this.socket = socket;
      const timeout = setTimeout(() => socket.close(), CONNECT_TIMEOUT_MS);
      socket.onopen = () => {
        clearTimeout(timeout);
        this.setStatus('open');
        this.sendPing();
        this.pingTimer = setInterval(() => this.sendPing(), PING_INTERVAL_MS);
        resolve();
      };
      socket.onmessage = ({ data }) => {
        const event = typeof data === 'string' ? parseServerEvent(data) : null;
        if (event) this.dispatch(event);
      };
      // `close` follows every error, so it is the only place that has to clean up.
      socket.onclose = () => {
        clearTimeout(timeout);
        reject(new Error('Could not reach the castle server.'));
        if (this.socket === socket) this.handleClosed();
      };
    });
  }

  close(): void {
    const { socket } = this;
    if (!socket) return;
    this.socket = null;
    socket.close();
    this.stopPinging();
    this.setStatus('closed');
  }

  on<T extends EventType>(type: T, handler: (event: EventOf<T>) => void): () => void {
    const set = this.handlers.get(type) ?? new Set();
    set.add(handler as (event: never) => void);
    this.handlers.set(type, set);
    return () => set.delete(handler as (event: never) => void);
  }

  /** Returns false, dropping the message, when there is no open connection. */
  send(message: ClientToServerMessage): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  createRoom(name: string, config?: Partial<RoomConfig>): boolean {
    return this.send({ type: 'create_room', protocolVersion: PROTOCOL_VERSION, name, ...(config && { config }) });
  }

  joinRoom(roomCode: string, name: string, role: 'player' | 'spectator_lobby'): boolean {
    return this.send({
      type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomCode: roomCode.trim().toUpperCase(), name, role,
    });
  }

  private dispatch(event: ServerToClientEvent): void {
    if (event.type === 'pong') {
      const sample = performance.now() - event.clientTimeMs;
      this.pingMs = this.pingMs === null ? sample : this.pingMs + (sample - this.pingMs) * 0.3;
    }
    for (const handler of this.handlers.get(event.type) ?? []) {
      try {
        handler(event as never);
      } catch (error) {
        // One broken view must not stop the others from seeing the event.
        console.error(`Handling ${event.type} failed`, error);
      }
    }
  }

  private sendPing(): void {
    this.send({ type: 'ping', clientTimeMs: performance.now() });
  }

  private handleClosed(): void {
    this.socket = null;
    this.stopPinging();
    this.setStatus('closed');
  }

  private stopPinging(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.pingMs = null;
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.onStatus?.(status);
  }
}
