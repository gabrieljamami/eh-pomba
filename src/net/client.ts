/**
 * The game's connection to a room on the room server (server/): creates rooms over HTTP and
 * talks to one room over a WebSocket. The server URL comes from VITE_MP_URL (.env.development
 * points at `wrangler dev`, .env.production at the deployed Worker).
 */
import { ServerClock } from './clock';
import type { ClientMsg, ErrorCode, ServerMsg } from './protocol';

export const MP_URL: string = (import.meta.env.VITE_MP_URL as string | undefined) ?? 'http://localhost:8787';

/** One id per browser tab, so two tabs are two players (and a reload keeps your place). */
export function clientId(): string {
  const key = 'ePomba.clientId';
  try {
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/**
 * Asks the server for a new room (Normal mode; the host changes it in the room); resolves to its code.
 * `teams`: a team room (TIME X TIME).
 */
export async function createRoom(teams = false, base = MP_URL): Promise<string> {
  const res = await fetch(`${base}/rooms${teams ? '?teams=1' : ''}`, { method: 'POST' });
  if (!res.ok) throw new Error(`create room: ${res.status}`);
  const body = (await res.json()) as { code: string };
  return body.code;
}

export type CloseReason = ErrorCode | 'LOST';

export class RoomClient {
  readonly clock = new ServerClock();
  onMessage: (m: ServerMsg) => void = () => {};
  /** Called once when the connection ends without the player leaving. */
  onClose: (reason: CloseReason) => void = () => {};
  private ws: WebSocket;
  private error: ErrorCode | null = null;
  private left = false;
  private pinger: ReturnType<typeof setInterval> | null = null;

  constructor(code: string, hello: Extract<ClientMsg, { t: 'hello' }>, base = MP_URL) {
    this.ws = new WebSocket(`${base.replace(/^http/, 'ws')}/rooms/${code}`);
    this.ws.addEventListener('open', () => {
      this.send(hello);
      // A burst of pings to sync the clock, then one every few seconds (also keeps it warm).
      let n = 0;
      const burst = setInterval(() => {
        this.ping();
        if (++n >= 5) clearInterval(burst);
      }, 150);
      this.pinger = setInterval(() => this.ping(), 4000);
    });
    this.ws.addEventListener('message', (e) => {
      let m: ServerMsg;
      try {
        m = JSON.parse(String(e.data)) as ServerMsg;
      } catch {
        return;
      }
      if (m.t === 'pong') this.clock.sample(m.t0, m.now, performance.now());
      if (m.t === 'error') this.error = m.code;
      this.onMessage(m);
    });
    this.ws.addEventListener('close', () => {
      if (this.pinger) clearInterval(this.pinger);
      if (!this.left) this.onClose(this.error ?? 'LOST');
      this.left = true;
    });
  }

  private ping(): void {
    this.send({ t: 'ping', t0: performance.now() });
  }

  send(m: ClientMsg): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  /** Leaves the room (no onClose). */
  leave(): void {
    this.left = true;
    if (this.pinger) clearInterval(this.pinger);
    this.ws.close(1000, 'bye');
  }
}
