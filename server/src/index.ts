/**
 * EH POMBA! room server: a Cloudflare Worker with one Durable Object per room (GDD §11.8).
 *
 *   POST /rooms[?mode=M][&teams=1]  → { code }  creates a room with a fresh 5-character code (initial mode, normal by
 *                                     default, the host changes it in the room; teams=1: a team room, fixed)
 *   GET  /rooms/:code     → WebSocket to that room (first message: hello)
 *   GET  /health          → ok
 *
 * The rules live in RoomCore (roomCore.ts); this file only wires sockets and timers to it.
 * Room state is in memory: a room lasts as long as its sockets.
 */
import { CODE_ALPHABET, CODE_LEN, isCode } from '../../src/net/text';
import { CLOSE_ERROR, isMode, parseClientMsg, STATE_INTERVAL_MS, type Mode, type ServerMsg } from '../../src/net/protocol';
import { RoomCore, type Conn } from './roomCore';

export interface Env {
  ROOMS: DurableObjectNamespace;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return s;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (url.pathname === '/health') return json({ ok: true });

    if (url.pathname === '/rooms' && req.method === 'POST') {
      const m = url.searchParams.get('mode');
      const mode: Mode = isMode(m) ? m : 'normal';
      const teams = url.searchParams.get('teams') === '1' ? '&teams=1' : '';
      for (let k = 0; k < 8; k++) {
        const code = randomCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch(`https://room/${code}/create?mode=${mode}${teams}`, { method: 'POST' });
        if (res.ok) return json({ code });
      }
      return json({ error: 'busy' }, 503);
    }

    const m = url.pathname.match(/^\/rooms\/([A-Z0-9]+)$/);
    if (m && req.headers.get('Upgrade') === 'websocket') {
      const code = m[1];
      if (!isCode(code)) return json({ error: 'bad code' }, 400);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch(new Request(`https://room/${code}/ws`, req));
    }
    return json({ error: 'not found' }, 404);
  },
};

export class Room {
  private core: RoomCore | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private state: DurableObjectState) {}

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const [, code, action] = url.pathname.split('/');
    if (action === 'create') {
      // Codes are random; a clash with a room that still has players is refused (the Worker retries).
      if (this.core && this.core.size > 0) return new Response('taken', { status: 409 });
      const m = url.searchParams.get('mode');
      await this.state.storage.put({ created: Date.now(), mode: isMode(m) ? m : 'normal', teams: url.searchParams.get('teams') === '1' });
      this.core = null; // an old, empty room with this code: start over with the new mode
      return new Response('ok');
    }
    if (action !== 'ws') return new Response('not found', { status: 404 });

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    server.accept();
    const conn: Conn = {
      send: (msg: ServerMsg) => {
        try {
          server.send(JSON.stringify(msg));
        } catch {
          // closed
        }
      },
      close: (c: number, reason: string) => {
        try {
          server.close(c, reason);
        } catch {
          // already closed
        }
      },
    };

    if (!(await this.state.storage.get('created'))) {
      conn.send({ t: 'error', code: 'NOT_FOUND' });
      conn.close(CLOSE_ERROR, 'NOT_FOUND');
      return new Response(null, { status: 101, webSocket: client });
    }

    const stored = await this.state.storage.get('mode');
    const teams = (await this.state.storage.get('teams')) === true;
    const core = (this.core ??= new RoomCore(code, () => Date.now(), Math.random, isMode(stored) ? stored : 'normal', teams));
    let id: string | null = null;
    server.addEventListener('message', (e) => {
      const msg = parseClientMsg(e.data);
      if (!msg) return;
      if (id === null) {
        id = core.join(conn, msg);
        if (id !== null) this.startTimer();
      } else core.message(id, msg);
    });
    const gone = () => {
      if (id !== null) core.leave(id, conn);
      id = null;
      if (core.size === 0) this.stopTimer();
    };
    server.addEventListener('close', gone);
    server.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: client });
  }

  private startTimer(): void {
    this.timer ??= setInterval(() => this.core?.flush(), STATE_INTERVAL_MS);
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}
