// ─────────────────────────────────────────────────────────────
//  BINGO ROYALE — Cloudflare Worker + Durable Object backend
//
//  Routes
//    POST /api/rooms              → create a room, returns { code, hostToken }
//    GET  /api/rooms/:code        → room info (exists, phase, players, max)
//    GET  /api/rooms/:code/ws     → WebSocket upgrade into the room's Durable Object
//    GET  /api/health             → "ok"
//    everything else              → static assets in /public (if ASSETS bound)
// ─────────────────────────────────────────────────────────────
import { DurableObject } from 'cloudflare:workers';
import {
  PATTERNS, INTERVALS, MIN_PLAYERS, MAX_PLAYERS, ROOM_CODE_RE,
  generateUniqueCard, emptyMarks, findWin, pointsForPlace, shuffle,
  randomToken, randomRoomCode, cleanName, letterFor,
} from './game.js';

const ROOM_IDLE_TTL_MS = 1000 * 60 * 60 * 48; // wipe rooms idle for 48 h with nobody connected
const CLAIM_COOLDOWN_MS = 2500;
const ROUND_COUNTDOWN_MS = 4000;              // 3-2-1-GO before the first auto draw
const MAX_MESSAGE_BYTES = 4096;
const MAX_HISTORY = 50;
const MAX_CLAIMS_LOG = 60;

// ── HTTP helpers ────────────────────────────────────────────
function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '*';
  const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes('*') || allowed.includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : allowed[0],
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
function json(data, status, request, env) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders(request, env) },
  });
}
function originAllowed(request, env) {
  const list = (env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim());
  if (list.includes('*')) return true;
  const origin = request.headers.get('Origin');
  return !origin || list.includes(origin);
}

// ── Worker entry ────────────────────────────────────────────
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith('/api/')) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });
      if (!originAllowed(request, env)) return json({ error: 'Origin not allowed' }, 403, request, env);

      if (path === '/api/health') return json({ ok: true, time: Date.now() }, 200, request, env);

      if (path === '/api/rooms' && request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch { /* defaults */ }
        for (let attempt = 0; attempt < 8; attempt++) {
          const code = randomRoomCode();
          const stub = env.BINGO_ROOM.get(env.BINGO_ROOM.idFromName(code));
          const res = await stub.init(code, body);
          if (res.ok) return json({ code, hostToken: res.hostToken }, 201, request, env);
        }
        return json({ error: 'Could not allocate a room code, please retry.' }, 503, request, env);
      }

      const m = path.match(/^\/api\/rooms\/([A-Za-z0-9]{6})(\/ws)?$/);
      if (m) {
        const code = m[1].toUpperCase();
        if (!ROOM_CODE_RE.test(code)) return json({ error: 'Invalid room code' }, 400, request, env);
        const stub = env.BINGO_ROOM.get(env.BINGO_ROOM.idFromName(code));
        if (m[2]) {
          if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
            return json({ error: 'Expected WebSocket upgrade' }, 426, request, env);
          }
          return stub.fetch(request);
        }
        return json(await stub.info(), 200, request, env);
      }
      return json({ error: 'Not found' }, 404, request, env);
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('BINGO ROYALE API is running.', { status: 200 });
  },
};

// ─────────────────────────────────────────────────────────────
//  Durable Object: one instance per room code
// ─────────────────────────────────────────────────────────────
export class BingoRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    // Lightweight heartbeat that does not wake the object from hibernation.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.ctx.blockConcurrencyWhile(async () => {
      this.room = (await this.ctx.storage.get('room')) || null;
    });
  }

  // ── RPC: create ───────────────────────────────────────────
  async init(code, opts = {}) {
    if (this.room) return { ok: false };
    const now = Date.now();
    this.room = {
      v: 1,
      code,
      hostToken: randomToken(24),
      createdAt: now,
      lastActivity: now,
      settings: sanitizeSettings(opts, { maxPlayers: 10, pattern: 'anyline', mode: 'manual', interval: 10, allowLateJoin: false }),
      phase: 'lobby',
      round: 1,
      roundStartedAt: null,
      paused: false,
      nextDrawAt: null,
      drawn: [],
      pool: [],
      players: [],
      kicked: [],
      winners: [],
      claims: [],
      history: [],
      roundRecorded: false,
    };
    await this.persist();
    return { ok: true, hostToken: this.room.hostToken };
  }

  // ── RPC: lobby info for the join screen ───────────────────
  async info() {
    const r = this.room;
    if (!r) return { exists: false };
    return {
      exists: true,
      code: r.code,
      phase: r.phase,
      players: r.players.length,
      maxPlayers: r.settings.maxPlayers,
      allowLateJoin: r.settings.allowLateJoin,
      pattern: r.settings.pattern,
    };
  }

  // ── WebSocket upgrade ─────────────────────────────────────
  async fetch(request) {
    if (!this.room) return new Response('Room not found', { status: 404 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: null, playerId: null, at: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  // ── WebSocket events (hibernation API) ────────────────────
  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) return;
    if (raw === 'ping') { ws.send('pong'); return; }
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    if (!this.room) {
      this.fatal(ws, 'ROOM_NOT_FOUND', 'This room no longer exists.', 4004);
      return;
    }
    const att = ws.deserializeAttachment() || {};

    if (msg.type === 'hello') return this.onHello(ws, msg);
    if (!att.role) return this.toast(ws, 'error', 'Not joined yet.');

    if (att.role === 'host') return this.onHostCommand(ws, msg);
    if (att.role === 'player') return this.onPlayerCommand(ws, att.playerId, msg);
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, 'closing'); } catch { /* already closed */ }
    await this.onSocketGone(ws);
  }

  async webSocketError(ws) {
    await this.onSocketGone(ws);
  }

  async onSocketGone(ws) {
    if (!this.room) return;
    const att = ws.deserializeAttachment() || {};
    if (att.role === 'player') {
      const p = this.player(att.playerId);
      if (p) p.lastSeen = Date.now();
      await this.persist();
    }
    this.broadcast(ws);
  }

  // ── Alarm: automatic draws + idle cleanup ─────────────────
  async alarm() {
    const r = this.room;
    if (!r) return;
    const now = Date.now();
    if (this.autoActive()) {
      if (r.nextDrawAt && now >= r.nextDrawAt - 250) {
        this.drawBall();
        r.nextDrawAt = r.pool.length ? Date.now() + r.settings.interval * 1000 : null;
        await this.commit();
        return;
      }
      await this.scheduleAlarm();
      return;
    }
    if (now - r.lastActivity > ROOM_IDLE_TTL_MS && this.ctx.getWebSockets().length === 0) {
      await this.ctx.storage.deleteAll();
      this.room = null;
      return;
    }
    await this.scheduleAlarm();
  }

  // ─────────────────────────────────────────────────────────
  //  Join / reconnect
  // ─────────────────────────────────────────────────────────
  async onHello(ws, msg) {
    const r = this.room;
    if (msg.role === 'host') {
      if (!safeEqual(String(msg.hostToken || ''), r.hostToken)) {
        return this.fatal(ws, 'BAD_HOST_TOKEN', 'Host access denied for this room.', 4005);
      }
      ws.serializeAttachment({ role: 'host', playerId: null, at: Date.now() });
      ws.send(JSON.stringify({ type: 'welcome', role: 'host', code: r.code }));
      r.lastActivity = Date.now();
      await this.persist();
      this.broadcast();
      return;
    }

    const token = String(msg.token || '');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return this.fatal(ws, 'BAD_TOKEN', 'Invalid session token.', 4005);
    if (r.kicked.includes(token)) return this.fatal(ws, 'KICKED', 'You were removed from this room by the host.', 4003);

    let p = r.players.find((x) => x.token === token);
    if (p) {
      // Reconnect: replace any older socket for this player (prevents duplicate sessions).
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) continue;
        const a = other.deserializeAttachment() || {};
        if (a.role === 'player' && a.playerId === p.id) {
          try {
            other.send(JSON.stringify({ type: 'error', code: 'REPLACED', fatal: true, message: 'This seat was opened on another tab or device.' }));
            other.serializeAttachment({ role: null, playerId: null });
            other.close(4001, 'Replaced by a newer session');
          } catch { /* ignore */ }
        }
      }
    } else {
      const name = cleanName(msg.name);
      if (name.length < 1) return this.fatal(ws, 'BAD_NAME', 'Please enter a nickname.', 4005);
      if (r.players.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
        return this.fatal(ws, 'NAME_TAKEN', `The nickname "${name}" is already taken in this room.`, 4005);
      }
      if (r.phase === 'ended') return this.fatal(ws, 'GAME_ENDED', 'This game has ended.', 4005);
      if (r.players.length >= r.settings.maxPlayers) return this.fatal(ws, 'ROOM_FULL', `Room is full (${r.settings.maxPlayers} players).`, 4005);
      if (r.phase === 'playing' && !r.settings.allowLateJoin) {
        return this.fatal(ws, 'IN_PROGRESS', 'A round is in progress. Ask the host to enable late joining, or wait for the next round.', 4005);
      }
      p = {
        id: randomToken(6),
        token,
        name,
        card: generateUniqueCard(r.players.map((x) => x.card)),
        marks: emptyMarks(),
        score: 0,
        roundPoints: 0,
        wonPlace: null,
        joinedAt: Date.now(),
        lastSeen: Date.now(),
        lastClaimAt: 0,
        claims: 0,
      };
      r.players.push(p);
      this.eventAll({ kind: 'joined', name: p.name }, ws);
    }
    ws.serializeAttachment({ role: 'player', playerId: p.id, at: Date.now() });
    ws.send(JSON.stringify({ type: 'welcome', role: 'player', code: r.code, playerId: p.id, name: p.name }));
    p.lastSeen = Date.now();
    r.lastActivity = Date.now();
    await this.commit();
  }

  // ─────────────────────────────────────────────────────────
  //  Player commands
  // ─────────────────────────────────────────────────────────
  async onPlayerCommand(ws, playerId, msg) {
    const r = this.room;
    const p = this.player(playerId);
    if (!p) return this.fatal(ws, 'KICKED', 'You are no longer in this room.', 4003);
    p.lastSeen = Date.now();

    switch (msg.type) {
      case 'mark': {
        const i = Number(msg.index);
        if (!Number.isInteger(i) || i < 0 || i > 24 || i === 12) return;
        if (r.phase !== 'playing') return this.toast(ws, 'warn', 'The round is not running.');
        const want = msg.marked !== false;
        if (want && !r.drawn.includes(p.card[i])) {
          this.send(ws, { type: 'state', state: this.view(ws.deserializeAttachment()) });
          return this.toast(ws, 'warn', `${letterFor(p.card[i])} ${p.card[i]} has not been called yet.`);
        }
        p.marks[i] = want;
        await this.persist();
        // Only the player and hosts need to know about marks.
        this.broadcast(null, (a) => a.role === 'host' || a.playerId === p.id);
        return;
      }
      case 'bingo': {
        if (r.phase !== 'playing') return this.toast(ws, 'warn', 'The round is not running.');
        if (p.wonPlace) return this.toast(ws, 'info', `You already won this round (#${p.wonPlace}).`);
        const now = Date.now();
        if (now - p.lastClaimAt < CLAIM_COOLDOWN_MS) return this.toast(ws, 'warn', 'Easy! Wait a moment before calling again.');
        p.lastClaimAt = now;
        p.claims++;
        const line = findWin(r.settings.pattern, p.card, p.marks, new Set(r.drawn));
        const claim = { id: randomToken(4), playerId: p.id, name: p.name, valid: !!line, at: now, balls: r.drawn.length };
        r.claims.unshift(claim);
        r.claims.length = Math.min(r.claims.length, MAX_CLAIMS_LOG);

        if (!line) {
          await this.persist();
          this.send(ws, { type: 'event', kind: 'notYet' });
          this.eventHosts({ kind: 'claim', name: p.name, valid: false });
          this.broadcast(null, (a) => a.role === 'host');
          return;
        }
        const place = r.winners.length + 1;
        const points = pointsForPlace(place);
        p.wonPlace = place;
        p.roundPoints = points;
        p.score += points;
        r.winners.push({ playerId: p.id, name: p.name, place, points, at: now, line, balls: r.drawn.length });
        this.eventAll({ kind: 'winner', playerId: p.id, name: p.name, place, points, line });
        this.eventHosts({ kind: 'claim', name: p.name, valid: true, place });

        if (r.players.every((x) => x.wonPlace)) {
          this.endRound('Everyone has a BINGO!');
        }
        await this.commit();
        return;
      }
      default:
        return;
    }
  }

  // ─────────────────────────────────────────────────────────
  //  Host commands
  // ─────────────────────────────────────────────────────────
  async onHostCommand(ws, msg) {
    const r = this.room;
    r.lastActivity = Date.now();
    const fail = (m) => this.toast(ws, 'error', m);

    switch (msg.type) {
      case 'settings': {
        const s = msg.settings || {};
        const next = sanitizeSettings(s, r.settings);
        if (next.maxPlayers < r.players.length) return fail(`There are already ${r.players.length} players in the room.`);
        if (r.phase === 'playing' && next.pattern !== r.settings.pattern) return fail('The pattern is locked while a round is running.');
        const modeChanged = next.mode !== r.settings.mode || next.interval !== r.settings.interval;
        r.settings = next;
        if (modeChanged && r.phase === 'playing') {
          r.nextDrawAt = this.autoActive() && r.pool.length ? Date.now() + next.interval * 1000 : null;
        }
        break;
      }
      case 'kick': {
        const p = this.player(String(msg.playerId));
        if (!p) return;
        r.players = r.players.filter((x) => x.id !== p.id);
        r.kicked.push(p.token);
        for (const sock of this.ctx.getWebSockets()) {
          const a = sock.deserializeAttachment() || {};
          if (a.role === 'player' && a.playerId === p.id) {
            try {
              sock.send(JSON.stringify({ type: 'error', code: 'KICKED', fatal: true, message: 'You were removed from this room by the host.' }));
              sock.serializeAttachment({ role: null, playerId: null });
              sock.close(4003, 'Removed by host');
            } catch { /* ignore */ }
          }
        }
        this.eventAll({ kind: 'left', name: p.name });
        if (r.phase === 'playing' && r.players.length && r.players.every((x) => x.wonPlace)) this.endRound('Everyone has a BINGO!');
        break;
      }
      case 'start': {
        if (r.phase !== 'lobby') return fail('Start is only available from the lobby. Use NEXT ROUND first.');
        if (r.players.length < MIN_PLAYERS) return fail('Wait for at least one player to join before starting.');
        r.phase = 'playing';
        r.roundStartedAt = Date.now();
        r.drawn = [];
        r.pool = shuffle(Array.from({ length: 75 }, (_, i) => i + 1));
        r.winners = [];
        r.claims = [];
        r.paused = false;
        r.roundRecorded = false;
        for (const p of r.players) { p.marks = emptyMarks(); p.wonPlace = null; p.roundPoints = 0; p.claims = 0; }
        r.nextDrawAt = r.settings.mode === 'auto' ? Date.now() + ROUND_COUNTDOWN_MS : null;
        this.eventAll({ kind: 'roundStart', round: r.round, pattern: r.settings.pattern });
        break;
      }
      case 'draw': {
        if (r.phase !== 'playing') return fail('No round is running.');
        if (r.paused) return fail('The game is paused. Resume to keep drawing.');
        if (!r.pool.length) return fail('All 75 balls have been drawn.');
        this.drawBall();
        if (this.autoActive()) r.nextDrawAt = r.pool.length ? Date.now() + r.settings.interval * 1000 : null;
        break;
      }
      case 'pause': {
        if (r.phase !== 'playing') return fail('No round is running.');
        r.paused = true;
        r.nextDrawAt = null;
        this.eventAll({ kind: 'paused' });
        break;
      }
      case 'resume': {
        if (r.phase !== 'playing') return fail('No round is running.');
        r.paused = false;
        r.nextDrawAt = this.autoActive() && r.pool.length ? Date.now() + r.settings.interval * 1000 : null;
        this.eventAll({ kind: 'resumed' });
        break;
      }
      case 'endRound': {
        if (r.phase !== 'playing') return fail('No round is running.');
        this.endRound('The host ended the round.');
        break;
      }
      case 'nextRound': {
        if (r.phase === 'playing') this.endRound('The host moved to the next round.');
        if (r.phase === 'ended') return fail('The game has ended. Use RESTART GAME to play again.');
        r.round += 1;
        this.resetToLobby();
        this.eventAll({ kind: 'newRound', round: r.round });
        break;
      }
      case 'restart': {
        r.round = 1;
        r.history = [];
        for (const p of r.players) p.score = 0;
        this.resetToLobby();
        this.eventAll({ kind: 'restarted' });
        break;
      }
      case 'endGame': {
        if (r.phase === 'playing') this.endRound('The host ended the game.');
        r.phase = 'ended';
        r.paused = false;
        r.nextDrawAt = null;
        this.eventAll({ kind: 'gameEnded' });
        break;
      }
      default:
        return;
    }
    await this.commit();
  }

  // ─────────────────────────────────────────────────────────
  //  Game helpers
  // ─────────────────────────────────────────────────────────
  autoActive() {
    const r = this.room;
    return !!r && r.phase === 'playing' && r.settings.mode === 'auto' && !r.paused && r.pool.length > 0;
  }

  drawBall() {
    const r = this.room;
    const n = r.pool.pop();
    if (n === undefined) return;
    r.drawn.push(n);
    r.lastActivity = Date.now();
    if (!r.pool.length) {
      r.nextDrawAt = null;
      this.eventAll({ kind: 'allDrawn' });
    }
  }

  endRound(reason) {
    const r = this.room;
    r.phase = 'roundOver';
    r.paused = false;
    r.nextDrawAt = null;
    this.recordHistory();
    this.eventAll({ kind: 'roundOver', reason, round: r.round });
  }

  recordHistory() {
    const r = this.room;
    if (r.roundRecorded || !r.roundStartedAt) return;
    r.roundRecorded = true;
    r.history.unshift({
      round: r.round,
      pattern: r.settings.pattern,
      balls: r.drawn.length,
      endedAt: Date.now(),
      winners: r.winners.map((w) => ({ name: w.name, place: w.place, points: w.points, balls: w.balls })),
    });
    r.history.length = Math.min(r.history.length, MAX_HISTORY);
  }

  resetToLobby() {
    const r = this.room;
    r.phase = 'lobby';
    r.paused = false;
    r.nextDrawAt = null;
    r.drawn = [];
    r.pool = [];
    r.winners = [];
    r.claims = [];
    r.roundStartedAt = null;
    r.roundRecorded = false;
    const cards = [];
    for (const p of r.players) {
      p.card = generateUniqueCard(cards);
      cards.push(p.card);
      p.marks = emptyMarks();
      p.wonPlace = null;
      p.roundPoints = 0;
      p.claims = 0;
    }
  }

  player(id) {
    return this.room?.players.find((p) => p.id === id) || null;
  }

  connectedPlayerIds(exclude) {
    const ids = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const a = ws.deserializeAttachment() || {};
      if (a.role === 'player' && a.playerId) ids.add(a.playerId);
    }
    return ids;
  }

  hostOnline(exclude) {
    return this.ctx.getWebSockets().some((ws) => ws !== exclude && (ws.deserializeAttachment() || {}).role === 'host');
  }

  /** Snapshot tailored to the recipient — players never see other players' cards or the host token. */
  view(att, online = this.connectedPlayerIds(), hostOnline = this.hostOnline()) {
    const r = this.room;
    const isHost = att?.role === 'host';
    const meP = att?.role === 'player' ? this.player(att.playerId) : null;
    const players = r.players.map((p) => ({
      id: p.id,
      name: p.name,
      connected: online.has(p.id),
      lastSeen: p.lastSeen,
      score: p.score,
      roundPoints: p.roundPoints,
      wonPlace: p.wonPlace,
      markedCount: p.marks.filter(Boolean).length - 1,
      ...(isHost ? { card: p.card, marks: p.marks, claims: p.claims } : {}),
    }));
    return {
      now: Date.now(),
      code: r.code,
      phase: r.phase,
      round: r.round,
      settings: r.settings,
      paused: r.paused,
      nextDrawAt: r.nextDrawAt,
      roundStartedAt: r.roundStartedAt,
      drawn: r.drawn,
      remaining: r.phase === 'playing' ? r.pool.length : 75 - r.drawn.length,
      players,
      winners: r.winners.map(({ playerId, name, place, points, balls }) => ({ playerId, name, place, points, balls })),
      history: r.history.slice(0, 10),
      hostOnline,
      isHost,
      me: meP ? { id: meP.id, name: meP.name, card: meP.card, marks: meP.marks, score: meP.score, wonPlace: meP.wonPlace,
        winLine: r.winners.find((w) => w.playerId === meP.id)?.line || null } : null,
      claims: isHost ? r.claims.slice(0, 30) : undefined,
      minPlayers: MIN_PLAYERS,
    };
  }

  broadcast(exclude = null, filter = null) {
    if (!this.room) return;
    const online = this.connectedPlayerIds(exclude);
    const hostOnline = this.hostOnline(exclude);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const a = ws.deserializeAttachment() || {};
      if (!a.role) continue;
      if (filter && !filter(a)) continue;
      this.send(ws, { type: 'state', state: this.view(a, online, hostOnline) });
    }
  }

  eventAll(event, exclude = null) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      if (!(ws.deserializeAttachment() || {}).role) continue;
      this.send(ws, { type: 'event', ...event });
    }
  }

  eventHosts(event) {
    for (const ws of this.ctx.getWebSockets()) {
      if ((ws.deserializeAttachment() || {}).role === 'host') this.send(ws, { type: 'event', ...event });
    }
  }

  send(ws, payload) {
    try { ws.send(JSON.stringify(payload)); } catch { /* socket gone */ }
  }

  toast(ws, level, message) {
    this.send(ws, { type: 'toast', level, message });
  }

  fatal(ws, code, message, closeCode) {
    this.send(ws, { type: 'error', code, message, fatal: true });
    try { ws.serializeAttachment({ role: null, playerId: null }); ws.close(closeCode || 4005, code); } catch { /* ignore */ }
  }

  async persist() {
    if (this.room) await this.ctx.storage.put('room', this.room);
  }

  async scheduleAlarm() {
    const r = this.room;
    if (!r) return;
    if (this.autoActive() && r.nextDrawAt) await this.ctx.storage.setAlarm(r.nextDrawAt);
    else await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
  }

  async commit() {
    await this.persist();
    await this.scheduleAlarm();
    this.broadcast();
  }
}

// ── utilities ───────────────────────────────────────────────
function sanitizeSettings(input, base) {
  const out = { ...base };
  const mp = Number(input.maxPlayers);
  if (Number.isInteger(mp)) out.maxPlayers = Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, mp));
  if (typeof input.pattern === 'string' && PATTERNS[input.pattern]) out.pattern = input.pattern;
  if (input.mode === 'auto' || input.mode === 'manual') out.mode = input.mode;
  const iv = Number(input.interval);
  if (INTERVALS.includes(iv)) out.interval = iv;
  if (typeof input.allowLateJoin === 'boolean') out.allowLateJoin = input.allowLateJoin;
  return out;
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
