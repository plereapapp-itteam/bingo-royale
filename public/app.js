/* ═══════════════════════════════════════════════════════════
   BINGO ROYALE — client
   ═══════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  // ── Config ────────────────────────────────────────────────
  const CFG = window.BINGO_CONFIG || {};
  const API_BASE = (CFG.serverUrl || location.origin).replace(/\/+$/, '');
  const WS_BASE = API_BASE.replace(/^http/i, 'ws');
  const LETTERS = ['B', 'I', 'N', 'G', 'O'];
  const letterFor = (n) => LETTERS[Math.floor((n - 1) / 15)];

  const ROWS = [0, 1, 2, 3, 4].map((r) => [0, 1, 2, 3, 4].map((c) => r * 5 + c));
  const COLS = [0, 1, 2, 3, 4].map((c) => [0, 1, 2, 3, 4].map((r) => r * 5 + c));
  const DIAGS = [[0, 6, 12, 18, 24], [4, 8, 12, 16, 20]];
  const PATTERNS = {
    anyline:    { label: 'Any Line',     sets: [...ROWS, ...COLS, ...DIAGS], on: ROWS[2], alt: [...COLS[1], ...DIAGS[0]] },
    horizontal: { label: 'Horizontal',   sets: ROWS,  on: ROWS[1], alt: [] },
    vertical:   { label: 'Vertical',     sets: COLS,  on: COLS[3], alt: [] },
    diagonal:   { label: 'Diagonal',     sets: DIAGS, on: [...DIAGS[0], ...DIAGS[1]], alt: [] },
    corners:    { label: 'Four Corners', sets: [[0, 4, 20, 24]], on: [0, 4, 20, 24], alt: [] },
    blackout:   { label: 'Blackout',     sets: [Array.from({ length: 25 }, (_, i) => i)], on: Array.from({ length: 25 }, (_, i) => i), alt: [] },
  };
  const PATTERN_FULL = { anyline: 'Any Line', horizontal: 'Horizontal Line', vertical: 'Vertical Line', diagonal: 'Diagonal Line', corners: 'Four Corners', blackout: 'Full Card / Blackout' };

  // ── Storage ───────────────────────────────────────────────
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const settings = Object.assign({ sound: true, volume: 70, voice: true, hints: true, reduceMotion: false, nickname: '' }, store.get('bingo.settings', {}));
  const saveSettings = () => store.set('bingo.settings', settings);
  const sessions = store.get('bingo.sessions', {});           // code -> { role, token|hostToken, name, at }
  const saveSessions = () => store.set('bingo.sessions', sessions);
  const randomToken = () => { const b = new Uint8Array(18); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); };

  // ── DOM helpers ───────────────────────────────────────────
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const setText = (sel, v) => $$(sel).forEach((e) => { if (e.textContent !== String(v)) e.textContent = v; });
  const hueOf = (s) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };

  function toast(message, level = 'info', ms = 2600) {
    const t = document.createElement('div');
    t.className = `toast ${level}`;
    t.textContent = message;
    $('#toasts').appendChild(t);
    while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
  }

  function confirmModal(title, text, okLabel = 'OK', cancelLabel = 'Cancel') {
    return new Promise((resolve) => {
      const m = $('#modal');
      $('.modal-title', m).textContent = title;
      $('.modal-text', m).textContent = text;
      $('#modal-ok').textContent = okLabel;
      $('#modal-cancel').textContent = cancelLabel;
      $('#modal-cancel').classList.toggle('hidden', !cancelLabel);
      m.classList.remove('hidden');
      const done = (v) => { m.classList.add('hidden'); $('#modal-ok').onclick = $('#modal-cancel').onclick = null; resolve(v); };
      $('#modal-ok').onclick = () => done(true);
      $('#modal-cancel').onclick = () => done(false);
    });
  }

  // ═════════════════════════════════════════════════════════
  //  SOUND (synthesised with Web Audio — no audio files needed)
  // ═════════════════════════════════════════════════════════
  const Sound = {
    ctx: null, master: null,
    unlock() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.setVolume();
    },
    setVolume() { if (this.master) this.master.gain.value = (settings.volume / 100) * 0.6; },
    ok() { return settings.sound && this.ctx && this.ctx.state === 'running'; },
    tone(freq, dur, { type = 'sine', vol = 0.5, when = 0, glide = null, attack = 0.005 } = {}) {
      const t = this.ctx.currentTime + when;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (glide) o.frequency.exponentialRampToValueAtTime(glide, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.master);
      o.start(t); o.stop(t + dur + 0.05);
    },
    noise(dur, vol = 0.2, when = 0, freq = 1200) {
      const t = this.ctx.currentTime + when;
      const len = Math.floor(this.ctx.sampleRate * dur);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq;
      const g = this.ctx.createGain(); g.gain.value = vol;
      src.connect(f); f.connect(g); g.connect(this.master);
      src.start(t);
    },
    // Full draw sequence, timed to the caller animation: blower whirr + clacking balls (0–1.2 s),
    // a "pop" as the ball leaves the globe (0.75 s). The chime and voice follow at 1.35 s.
    drawing() {
      if (!this.ok()) return;
      const c = this.ctx, t = c.currentTime;
      const len = Math.floor(c.sampleRate * 1.3), buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = c.createBufferSource(); src.buffer = buf;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.8;
      f.frequency.setValueAtTime(500, t); f.frequency.linearRampToValueAtTime(1400, t + 0.6); f.frequency.linearRampToValueAtTime(700, t + 1.2);
      const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.22, t + 0.15); g.gain.setValueAtTime(0.22, t + 0.9); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.25);
      src.connect(f); f.connect(g); g.connect(this.master); src.start(t);
      for (let i = 0; i < 22; i++) {
        const w = Math.random() * 1.1;
        this.tone(1800 + Math.random() * 2200, 0.035, { type: 'triangle', vol: 0.07 + Math.random() * 0.1, when: w });
      }
      this.tone(190, 0.18, { type: 'sine', vol: 0.55, glide: 70, when: 0.5 });
      this.noise(0.06, 0.25, 0.5, 1800);
      this.noise(0.6, 0.08, 0.55, 420);
      for (let i = 0; i < 6; i++) this.tone(900 + i * 60, 0.03, { type: 'triangle', vol: 0.06, when: 0.6 + i * 0.09 });
      this.tone(2400, 0.06, { type: 'triangle', vol: 0.22, when: 1.12 });
      this.tone(1700, 0.08, { type: 'triangle', vol: 0.16, when: 1.17 });
    },
    rattle() { if (!this.ok()) return; for (let i = 0; i < 9; i++) this.tone(300 + Math.random() * 500, 0.05, { type: 'triangle', vol: 0.12, when: i * 0.07 }); this.noise(0.7, 0.12, 0, 2500); },
    ball() { if (!this.ok()) return; [784, 988, 1175].forEach((f, i) => this.tone(f, 0.9, { type: 'triangle', vol: 0.32, when: i * 0.06 })); this.tone(1568, 1.2, { vol: 0.12, when: 0.18 }); },
    mark() { if (!this.ok()) return; this.tone(880, 0.12, { type: 'sine', vol: 0.4, glide: 440 }); this.noise(0.05, 0.15, 0, 3000); },
    unmark() { if (!this.ok()) return; this.tone(440, 0.1, { type: 'sine', vol: 0.25, glide: 300 }); },
    tick() { if (!this.ok()) return; this.tone(1200, 0.06, { type: 'square', vol: 0.12 }); },
    go() { if (!this.ok()) return; this.tone(660, 0.18, { type: 'square', vol: 0.18 }); this.tone(990, 0.4, { type: 'square', vol: 0.18, when: 0.12 }); },
    error() { if (!this.ok()) return; this.tone(220, 0.35, { type: 'sawtooth', vol: 0.18, glide: 110 }); this.tone(233, 0.35, { type: 'sawtooth', vol: 0.12, glide: 116 }); },
    join() { if (!this.ok()) return; this.tone(660, 0.12, { vol: 0.25 }); this.tone(990, 0.2, { vol: 0.25, when: 0.08 }); },
    claim() { if (!this.ok()) return; this.tone(523, 0.12, { type: 'square', vol: 0.15 }); this.tone(784, 0.25, { type: 'square', vol: 0.15, when: 0.1 }); },
    win() {
      if (!this.ok()) return;
      const seq = [523, 659, 784, 1047, 784, 1047, 1319];
      seq.forEach((f, i) => this.tone(f, 0.28, { type: 'triangle', vol: 0.34, when: i * 0.11 }));
      [523, 659, 784, 1047].forEach((f) => this.tone(f, 1.6, { type: 'sine', vol: 0.18, when: 0.8 }));
      for (let i = 0; i < 6; i++) this.noise(0.4, 0.18, 1 + i * 0.35, 800 + Math.random() * 1500);
    },
  };
  // Caller voice (browser speech synthesis). Picks the clearest English voice available and
  // calls the ball bingo-hall style: "B, 12. B, one, two."
  const Voice = {
    voice: null,
    ok: 'speechSynthesis' in window,
    pick() {
      if (!this.ok) return;
      const vs = speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang));
      const prefs = [/Google US English/i, /Samantha/i, /Daniel/i, /Aria|Jenny|Guy/i, /Google UK English Male/i, /en-US/i, /en-GB/i];
      this.voice = prefs.map((re) => vs.find((v) => re.test(v.name) || re.test(v.lang))).find(Boolean) || vs[0] || null;
    },
    unlock() {
      // iOS/Safari only allow speech after a tap: speak a silent word once inside the gesture.
      if (!this.ok || this.unlocked) return;
      this.unlocked = true;
      try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch { /* ignore */ }
    },
    seq: 0,
    utter(text, rate) {
      const u = new SpeechSynthesisUtterance(text);
      if (!this.voice) this.pick();
      if (this.voice) u.voice = this.voice;
      u.lang = this.voice?.lang || 'en-US';
      u.rate = rate; u.pitch = 0.95; u.volume = Math.min(1, settings.volume / 100 + 0.15);
      return u;
    },
    stop() {
      this.seq++;
      try { if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel(); } catch { /* ignore */ }
    },
    say(text) {
      if (!this.ok || !settings.voice || !settings.sound) return;
      this.stop();
      try { const u = this.utter(text, 0.9); setTimeout(() => speechSynthesis.speak(u), 60); } catch { /* ignore */ } // Chrome drops a speak() right after cancel()
    },
    // Speak a list of [text, pauseAfterMs] parts one after another, slowly, with real pauses in between.
    // A newer call (next ball, mute) cancels the rest.
    sayParts(parts, rate = 0.78) {
      if (!this.ok || !settings.voice || !settings.sound) return;
      this.stop();
      const id = this.seq;
      const next = (i) => {
        if (id !== this.seq || i >= parts.length || !settings.voice || !settings.sound) return;
        const [text, pause] = parts[i];
        let done = false;
        const go = () => { if (done) return; done = true; setTimeout(() => next(i + 1), pause); };
        try {
          const u = this.utter(text, rate);
          u.onend = go; u.onerror = go;
          speechSynthesis.speak(u);
        } catch { /* ignore */ }
        setTimeout(go, 700 + text.length * 260); // safety net if a browser never fires onend
      };
      setTimeout(() => next(0), 60);
    },
  };
  if (Voice.ok) { Voice.pick(); speechSynthesis.addEventListener?.('voiceschanged', () => Voice.pick()); }
  // Bingo-hall call, slow and spaced:  "B" … (2 s) … "10" … "1" … (0.5 s) … "0"     single digit: "B" … (2 s) … "7"
  function speakBall(n) {
    const L = letterFor(n);
    // Spoken by sound, not as a capital letter (some voices read a lone "B" as "capital B").
    const SAY = { B: 'bee', I: 'eye', N: 'en', G: 'gee', O: 'oh' };
    const parts = [[SAY[L], 2000]];
    if (n > 9) { const [a, b] = String(n); parts.push([String(n), 700], [a, 500], [b, 0]); }
    else parts.push([String(n), 0]);
    Voice.sayParts(parts);
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, () => { Sound.unlock(); Voice.unlock(); setTimeout(updateSoundGate, 400); }, { passive: true }));
  // Browsers block audio until the page is tapped — show a button until sound is unlocked.
  function updateSoundGate() {
    const gate = document.getElementById('sound-gate');
    if (!gate) return;
    const onGameScreen = !!document.querySelector('#screen-game.active, #screen-lobby.active, #screen-host.active');
    const running = Sound.ctx && Sound.ctx.state === 'running';
    gate.classList.toggle('hidden', !(onGameScreen && settings.sound && !running));
  }
  setInterval(updateSoundGate, 1000);

  // ═════════════════════════════════════════════════════════
  //  BACKGROUND PARTICLES
  // ═════════════════════════════════════════════════════════
  const Particles = (() => {
    const c = $('#bg-particles');
    const g = c.getContext('2d');
    let w, h, dpr, parts = [], props = [];
    const CHIP = ['#c8102e', '#1f4fd1', '#0f8a4a', '#1b1b1b', '#7b2cbf'];
    const SUITS = [['♠', '#10131f'], ['♥', '#c8102e'], ['♦', '#c8102e'], ['♣', '#10131f']];
    function resize() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = c.width = innerWidth * dpr; h = c.height = innerHeight * dpr;
      const n = Math.round(Math.min(60, (innerWidth * innerHeight) / 26000));
      parts = Array.from({ length: n }, () => spawn(true));
      const m = innerWidth < 820 ? 6 : 12;
      props = Array.from({ length: m }, () => spawnProp(true));
    }
    function spawn(any) {
      const gold = Math.random() < 0.55;
      return { x: Math.random() * w, y: any ? Math.random() * h : h + 20, r: (Math.random() * 2.2 + 0.6) * dpr, vy: -(Math.random() * 0.35 + 0.08) * dpr, vx: (Math.random() - 0.5) * 0.15 * dpr,
        a: Math.random() * 0.6 + 0.2, tw: Math.random() * Math.PI * 2, col: gold ? '245,197,66' : '111,141,255' };
    }
    function spawnProp(any) {
      const kind = ['chip', 'chip', 'card', 'card', 'die'][Math.floor(Math.random() * 5)];
      const size = (kind === 'chip' ? 16 + Math.random() * 14 : kind === 'card' ? 22 + Math.random() * 12 : 13 + Math.random() * 6) * dpr;
      return { kind, size, x: Math.random() * w, y: any ? Math.random() * h : -60 * dpr, vy: (0.12 + Math.random() * 0.22) * dpr, vx: (Math.random() - 0.5) * 0.18 * dpr,
        rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.006, flip: Math.random() * 6.28, a: 0.13 + Math.random() * 0.13,
        col: CHIP[Math.floor(Math.random() * CHIP.length)], suit: SUITS[Math.floor(Math.random() * 4)], pips: 1 + Math.floor(Math.random() * 6) };
    }
    function rr(x, y, ww, hh, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + ww, y, x + ww, y + hh, r); g.arcTo(x + ww, y + hh, x, y + hh, r); g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + ww, y, r); g.closePath(); }
    function drawProp(p) {
      g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.globalAlpha = p.a; g.shadowBlur = 0;
      const s = p.size, sx = Math.max(0.25, Math.abs(Math.cos(p.flip)));
      if (p.kind === 'chip') {
        g.scale(1, 0.55 + 0.45 * sx);
        g.fillStyle = p.col; g.beginPath(); g.arc(0, 0, s, 0, 6.283); g.fill();
        g.fillStyle = '#f4f0e6';
        for (let k = 0; k < 8; k++) { g.save(); g.rotate((k / 8) * 6.283); g.fillRect(-s * 0.12, -s, s * 0.24, s * 0.26); g.restore(); }
        g.strokeStyle = 'rgba(244,240,230,.9)'; g.lineWidth = s * 0.07; g.setLineDash([s * 0.18, s * 0.14]);
        g.beginPath(); g.arc(0, 0, s * 0.62, 0, 6.283); g.stroke(); g.setLineDash([]);
        g.fillStyle = '#f5c542'; g.beginPath(); g.arc(0, 0, s * 0.2, 0, 6.283); g.fill();
      } else if (p.kind === 'card') {
        g.scale(sx, 1);
        const cw = s, ch = s * 1.4;
        g.fillStyle = '#f7f3ea'; rr(-cw / 2, -ch / 2, cw, ch, s * 0.12); g.fill();
        g.strokeStyle = '#c9a227'; g.lineWidth = s * 0.04; rr(-cw / 2 + s * 0.08, -ch / 2 + s * 0.08, cw - s * 0.16, ch - s * 0.16, s * 0.08); g.stroke();
        g.fillStyle = p.suit[1]; g.font = `${s * 0.7}px Georgia, serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(p.suit[0], 0, s * 0.04);
      } else {
        g.fillStyle = '#f7f3ea'; rr(-s, -s, s * 2, s * 2, s * 0.35); g.fill();
        g.fillStyle = '#c8102e';
        const P = { 1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]], 4: [[-1, -1], [1, -1], [-1, 1], [1, 1]], 5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], 6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]] }[p.pips];
        for (const [a, b] of P) { g.beginPath(); g.arc(a * s * 0.5, b * s * 0.5, s * 0.18, 0, 6.283); g.fill(); }
      }
      g.restore();
    }
    function frame() {
      g.clearRect(0, 0, w, h);
      const still = settings.reduceMotion;
      for (const p of props) {
        if (!still) { p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.flip += 0.008; }
        if (p.y > h + 80 * dpr) Object.assign(p, spawnProp(false));
        drawProp(p);
      }
      for (const p of parts) {
        if (!still) { p.x += p.vx; p.y += p.vy; p.tw += 0.03; }
        if (p.y < -20) Object.assign(p, spawn(false));
        const a = p.a * (0.6 + 0.4 * Math.sin(p.tw));
        g.beginPath(); g.fillStyle = `rgba(${p.col},${a})`; g.shadowColor = `rgba(${p.col},${a})`; g.shadowBlur = 8 * dpr;
        g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill();
      }
      g.shadowBlur = 0;
      requestAnimationFrame(frame);
    }
    addEventListener('resize', resize);
    resize(); requestAnimationFrame(frame);
    return {};
  })();
  // Marquee light bulbs around the menu logo
  $$('.marquee .bulbs').forEach((row) => { const n = row.classList.contains('left') || row.classList.contains('right') ? 6 : 18; row.innerHTML = '<i></i>'.repeat(n); });

  // ═════════════════════════════════════════════════════════
  //  BALL MACHINE (canvas physics globe)
  // ═════════════════════════════════════════════════════════
  const BALL_COLORS = { B: '#2f7bff', I: '#ff3b5c', N: '#a26bff', G: '#1fc773', O: '#ff9f1c' };
  class BallMachine {
    constructor(canvas) {
      this.c = canvas; this.g = canvas.getContext('2d');
      this.size = 360; this.cx = 180; this.cy = 170; this.R = 140; this.br = 15;
      this.balls = []; this.energy = 0.35; this.burstUntil = 0; this.target = 26;
      this.setup();
      this.loop = this.loop.bind(this);
      requestAnimationFrame(this.loop);
    }
    setup() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.c.width = this.size * dpr; this.c.height = this.size * dpr;
      this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
      while (this.balls.length < this.target) this.balls.push(this.newBall());
    }
    newBall() {
      const n = 1 + Math.floor(Math.random() * 75);
      const a = Math.random() * Math.PI * 2, d = Math.random() * (this.R - this.br - 4);
      return { n, x: this.cx + Math.cos(a) * d, y: this.cy + Math.sin(a) * d, vx: (Math.random() - 0.5) * 3, vy: (Math.random() - 0.5) * 3, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.2, col: BALL_COLORS[letterFor(n)] };
    }
    setRemaining(rem) {
      this.target = rem <= 0 ? 0 : Math.max(3, Math.round((rem / 75) * 26));
      while (this.balls.length > this.target) this.balls.pop();
      while (this.balls.length < this.target) this.balls.push(this.newBall());
    }
    burst(ms = 1100) { this.burstUntil = performance.now() + ms; }
    loop(now) {
      requestAnimationFrame(this.loop);
      if (document.hidden || !this.c.offsetParent) return;
      const bursting = now < this.burstUntil;
      const reduce = settings.reduceMotion;
      const blow = reduce ? 0.05 : bursting ? 1.6 : this.energy;
      const { cx, cy, R, br } = this;
      for (const b of this.balls) {
        b.vy += 0.32; // gravity
        if (b.y > cy + R * 0.35) { b.vy -= blow * (0.6 + Math.random()); b.vx += (Math.random() - 0.5) * blow * 1.4; }
        b.vx *= 0.995; b.vy *= 0.995;
        b.x += b.vx; b.y += b.vy;
        b.rot += b.vr + b.vx * 0.02;
        const dx = b.x - cx, dy = b.y - cy, dist = Math.hypot(dx, dy), max = R - br - 3;
        if (dist > max) {
          const nx = dx / dist, ny = dy / dist;
          b.x = cx + nx * max; b.y = cy + ny * max;
          const dot = b.vx * nx + b.vy * ny;
          b.vx -= 1.75 * dot * nx; b.vy -= 1.75 * dot * ny;
          b.vr += (b.vx * ny - b.vy * nx) * 0.01;
        }
      }
      for (let i = 0; i < this.balls.length; i++) {
        for (let j = i + 1; j < this.balls.length; j++) {
          const a = this.balls[i], b = this.balls[j];
          const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), min = br * 2;
          if (d > 0 && d < min) {
            const nx = dx / d, ny = dy / d, ov = (min - d) / 2;
            a.x -= nx * ov; a.y -= ny * ov; b.x += nx * ov; b.y += ny * ov;
            const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
            if (rel < 0) { const imp = rel * 0.9; a.vx += imp * nx; a.vy += imp * ny; b.vx -= imp * nx; b.vy -= imp * ny; }
          }
        }
      }
      this.draw(bursting);
    }
    draw(bursting) {
      const g = this.g, { cx, cy, R, br } = this;
      g.clearRect(0, 0, this.size, this.size);
      // stand
      const sg = g.createLinearGradient(0, cy + R - 10, 0, this.size);
      sg.addColorStop(0, '#ffe08a'); sg.addColorStop(0.5, '#c99a2a'); sg.addColorStop(1, '#6e4c06');
      g.fillStyle = sg;
      g.beginPath(); g.moveTo(cx - 46, cy + R - 6); g.lineTo(cx + 46, cy + R - 6); g.lineTo(cx + 78, this.size - 6); g.lineTo(cx - 78, this.size - 6); g.closePath(); g.fill();
      // globe back
      const bg = g.createRadialGradient(cx - R * 0.3, cy - R * 0.4, R * 0.1, cx, cy, R);
      bg.addColorStop(0, 'rgba(150,180,255,0.20)'); bg.addColorStop(0.7, 'rgba(40,70,190,0.18)'); bg.addColorStop(1, 'rgba(120,160,255,0.35)');
      g.fillStyle = bg; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
      // balls
      g.save(); g.beginPath(); g.arc(cx, cy, R - 2, 0, Math.PI * 2); g.clip();
      for (const b of this.balls) {
        const grd = g.createRadialGradient(b.x - br * 0.4, b.y - br * 0.45, 1, b.x, b.y, br);
        grd.addColorStop(0, '#ffffff'); grd.addColorStop(0.25, b.col); grd.addColorStop(1, shade(b.col, -0.45));
        g.fillStyle = grd; g.beginPath(); g.arc(b.x, b.y, br, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.95)'; g.beginPath(); g.arc(b.x, b.y, br * 0.55, 0, Math.PI * 2); g.fill();
        g.save(); g.translate(b.x, b.y); g.rotate(Math.sin(b.rot) * 0.9);
        g.fillStyle = '#141a3a'; g.font = `800 ${br * 0.72}px Outfit, system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(String(b.n), 0, 1); g.restore();
      }
      g.restore();
      // glass rim + highlights
      g.lineWidth = 6; g.strokeStyle = 'rgba(255,224,138,0.9)'; g.shadowColor = bursting ? 'rgba(245,197,66,0.95)' : 'rgba(47,91,255,0.7)'; g.shadowBlur = bursting ? 28 : 16;
      g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke(); g.shadowBlur = 0;
      g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,0.25)'; g.beginPath(); g.arc(cx, cy, R - 8, Math.PI * 1.1, Math.PI * 1.45); g.stroke();
      const hl = g.createRadialGradient(cx - R * 0.45, cy - R * 0.5, 2, cx - R * 0.45, cy - R * 0.5, R * 0.45);
      hl.addColorStop(0, 'rgba(255,255,255,0.45)'); hl.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = hl; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
      // top cap
      g.fillStyle = '#c99a2a'; g.beginPath(); g.ellipse(cx, cy - R + 2, 18, 7, 0, 0, Math.PI * 2); g.fill();
    }
  }
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    r = Math.round(r * (1 + amt)); g = Math.round(g * (1 + amt)); b = Math.round(b * (1 + amt));
    return `rgb(${Math.max(0, Math.min(255, r))},${Math.max(0, Math.min(255, g))},${Math.max(0, Math.min(255, b))})`;
  }
  const machines = $$('.ball-machine').map((c) => new BallMachine(c));

  // ═════════════════════════════════════════════════════════
  //  3D STAGE — real machine, ball rolling out of the pipe, and the doctor caller (sprite frames)
  // ═════════════════════════════════════════════════════════
  const BALL_HEX = { B: '#2f7bff', I: '#ff3b5c', N: '#a26bff', G: '#1fc773', O: '#ff9f1c' };
  // Stage geometry in "machine widths": machine is 1×1 at top-left, stage is 1.6 × 1.24,
  // doctor sprite cell (444 px) is 0.95 wide with its top-left at (0.746, 0.3157).
  const U = { W: 1.6, H: 1.24, DL: 0.8087, DT: 0.3157, DS: 0.95, MT: 0.0402 }; // MT = machine nudged down so the tray meets his hand
  const FRAME_URL = {};
  [['draw', 31], ['cheer', 18]].forEach(([sh, n]) => { for (let i = 1; i <= n; i++) { const im = new Image(); im.src = `img/${sh}${i}.webp`; FRAME_URL[sh + i] = im.src; } });
  const CHEER = Array.from({ length: 18 }, (_, i) => `cheer${i + 1}`);
  // Where the ball sits in the doctor's hand in each frame: [x, y, diameter] in sprite-cell pixels.
  const HELD = {"draw10": [50.6, 188.6, 51.6], "draw11": [56.0, 188.0, 50.6], "draw12": [80.8, 188.0, 48.9], "draw13": [94.5, 186.5, 49.5], "draw14": [122.5, 175.0, 53.9], "draw15": [163.9, 174.0, 48.7], "draw16": [185.0, 177.5, 48.4], "draw17": [173.5, 180.0, 49.5], "draw18": [159.0, 176.5, 49.5], "draw19": [156.0, 177.5, 50.6], "draw20": [147.0, 172.0, 48.4], "draw21": [120.5, 160.5, 49.5], "draw22": [120.5, 157.5, 53.9], "draw23": [109.0, 146.5, 59.4], "draw24": [95.0, 128.3, 66.0], "draw25": [100.5, 122.0, 64.9], "draw26": [100.5, 128.0, 64.9], "draw27": [98.5, 127.0, 62.7], "draw28": [94.0, 128.6, 63.8], "draw29": [90.0, 128.0, 63.8], "draw30": [86.0, 129.0, 66.0], "draw31": [80.0, 131.0, 70.4], "draw32": [118.5, 124.0, 56.1]};
  // Path through the glass pipe into the tray (machine image pixels, 1254 px wide).
  const PIPE = [[840, 520], [930, 524], [990, 545], [1025, 600], [1032, 680], [1032, 790], [1040, 850], [1150, 852]]
    .map(([x, y]) => [(x / 1254 / U.W) * 100, ((y / 1254 + U.MT) / U.H) * 100]);
  // Smooth the pipe into ~40 points (Catmull-Rom) and time them by distance travelled, so the ball eases out of
  // the globe, speeds up as it drops down the pipe, then rolls and settles in the tray.
  const PIPE_PATH = (() => {
    const P = PIPE, pts = [];
    for (let i = 0; i < P.length - 1; i++) {
      const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(P.length - 1, i + 2)];
      for (let k = 0; k < 6; k++) {
        const t = k / 6, t2 = t * t, t3 = t2 * t;
        pts.push([0, 1].map((j) => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3)));
      }
    }
    pts.push(P[P.length - 1]);
    const dist = [0];
    for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) * (U.H / U.W)));
    const total = dist.at(-1);
    // time per distance: slow out of the globe, fast down the drop, gentle roll into the tray
    return pts.map((p, i) => { const d = dist[i] / total; return { x: p[0], y: p[1], d, t: d < 0.5 ? Math.pow(d / 0.5, 0.75) * 0.55 : 0.55 + Math.pow((d - 0.5) / 0.5, 1.6) * 0.45 }; });
  })();
  const CALL_AT = 1150 + 20 * 70; // ms after the draw when he presents the ball and calls it (frame 30)
  const ballHTML = (n, cls = '') => { const L = letterFor(n); return `<span class="rball ${L} ${cls}"><span><i>${L}</i><b>${n}</b></span></span>`; };

  class Caller {
    constructor(stage) {
      this.stage = stage; this.el = $('.caller', stage); this.timers = []; this.busy = false; this.heldOn = false;
      // Every frame is its own pre-decoded <img>; switching frames only flips classes, so nothing ever flashes blank.
      this.layers = {};
      Object.keys(FRAME_URL).forEach((name) => {
        const im = document.createElement('img'); im.alt = ''; im.draggable = false; im.decoding = 'sync'; im.src = FRAME_URL[name];
        im.decode?.().catch(() => {});
        this.el.appendChild(im); this.layers[name] = im;
      });
      this.bubble = document.createElement('div'); this.bubble.className = 'caller-bubble'; this.bubble.innerHTML = '<b></b><span></span>';
      this.travel = document.createElement('span'); this.travel.className = 'rball travel-ball';
      this.held = document.createElement('span'); this.held.className = 'rball held-ball';
      stage.append(this.bubble, this.travel);
      this.el.appendChild(this.held); // inside the doctor box: moves and breathes exactly with his hand
      this.travel.style.width = `${(58 / 1254 / U.W) * 100}%`;
      this.frame('draw1');
    }
    frame(name) {
      if (this.cur !== name) {
        const next = this.layers[name], prev = this.cur && this.layers[this.cur];
        if (prev) { prev.className = 'leaving'; clearTimeout(prev._t); prev._t = setTimeout(() => { if (prev.className === 'leaving') prev.className = ''; }, 140); }
        clearTimeout(next._t); next.className = 'on'; // new pose appears instantly on top; the old one fades out underneath
        this.cur = name;
      }
      const h = HELD[name];
      if (h && this.heldOn) Object.assign(this.held.style, { display: 'block', left: `${(h[0] / 444) * 100}%`, top: `${(h[1] / 444) * 100}%`, width: `${(h[2] / 444) * 100}%` });
      else this.held.style.display = 'none';
    }
    setBall(el, n, role) { const L = letterFor(n); el.className = `rball ${L} ${role}`; el.innerHTML = `<span><i>${L}</i><b>${n}</b></span>`; }
    clear() {
      this.timers.forEach(clearTimeout); this.timers = [];
      this.bubble.classList.remove('show'); this.stage.classList.remove('drawing'); this.el.classList.remove('shake');
      (this.anims || []).forEach((a) => a.cancel()); this.anims = [];
      this.travel.style.display = 'none'; this.heldOn = false; this.held.style.display = 'none';
    }
    at(ms, fn) { this.timers.push(setTimeout(fn, ms)); }
    say(letter, text, color, ms) {
      $('b', this.bubble).textContent = letter || '';
      $('span', this.bubble).textContent = text;
      this.bubble.style.setProperty('--bc', color || 'var(--ball-b)');
      this.bubble.classList.add('show');
      this.at(ms, () => this.bubble.classList.remove('show'));
    }
    // 0 ms machine roars → 500 ms ball pops out and rolls down the pipe into the tray → 600 ms doctor reaches
    // → 1150 ms grabs it → reads it → 2550 ms presents it and calls it → back to idle after the call.
    draw(n) {
      this.clear(); this.busy = true;
      const L = letterFor(n), col = BALL_HEX[L];
      this.setBall(this.travel, n, 'travel-ball'); this.setBall(this.held, n, 'held-ball');
      this.travel.style.width = `${(58 / 1254 / U.W) * 100}%`;
      this.stage.classList.add('drawing');
      // 32-frame draw: look at the machine (1–4) → reach for the tray (5–9) → grab (10) → bring it in and read it (11–23)
      // → raise it (24–29) → present it with the other arm open and call it (30–31).
      ['draw1', 'draw2', 'draw3', 'draw4'].forEach((f, i) => this.at(i * 110, () => this.frame(f)));
      this.at(500, () => {
        this.travel.style.display = 'block';
        if (this.travel.animate) {
          const end = PIPE_PATH.at(-1);
          const frames = PIPE_PATH.map((p) => ({ left: `${p.x}%`, top: `${p.y}%`, transform: `translate(-50%, -50%) rotate(${Math.round(p.d * 900)}deg)`, offset: p.t }));
          frames.push({ left: `${end.x}%`, top: `${end.y}%`, transform: 'translate(-50%, -50%) rotate(900deg)', offset: 1 });
          this.anims.push(this.travel.animate(frames, { duration: 640, easing: 'linear', fill: 'forwards' }));
          // small settle bounce in the tray
          this.at(650, () => { this.anims.push(this.travel.animate([{ transform: 'translate(-50%, -50%) rotate(900deg)' }, { transform: 'translate(-50%, -62%) rotate(930deg)' }, { transform: 'translate(-50%, -50%) rotate(945deg)' }], { duration: 220, easing: 'ease-out', fill: 'forwards' }));
            Object.assign(this.travel.style, { left: `${end.x}%`, top: `${end.y}%` }); });
        } else Object.assign(this.travel.style, { left: `${PIPE.at(-1)[0]}%`, top: `${PIPE.at(-1)[1]}%` });
      });
      this.at(1200, () => this.stage.classList.remove('drawing'));
      ['draw5', 'draw6', 'draw7', 'draw8', 'draw9'].forEach((f, i) => this.at(450 + i * 150, () => this.frame(f)));
      this.at(1150, () => { this.travel.style.display = 'none'; this.heldOn = true; this.frame('draw10'); });
      for (let k = 11; k <= 29; k++) this.at(1150 + (k - 10) * 70, () => this.frame(`draw${k}`));
      this.at(CALL_AT, () => { this.frame('draw30'); this.say(L, ` ${n}!`, col, n > 9 ? 4800 : 3000); });
      this.at(CALL_AT + 70, () => this.frame('draw31'));
      // Frame 32 is skipped: its ball-holding hand has extra fingers, so he holds the frame 31 pose (five fingers).
      this.at(CALL_AT + (n > 9 ? 4950 : 3150), () => { this.heldOn = false; this.frame('draw1'); this.busy = false; });
    }
    play(frames, step) { frames.forEach((f, i) => this.at(i * step, () => this.frame(f))); return frames.length * step; }
    cheer(name) {
      this.clear(); this.busy = true;
      // 18-frame celebration: open arms → fist pumps → crouch → jump → land → clap → thumbs up (held).
      const t = this.play(CHEER, 130);
      this.say('', name ? `BINGO, ${name}!` : 'BINGO!', null, 2800);
      this.at(t + 900, () => { this.frame('draw1'); this.busy = false; });
    }
    wave(line) {
      if (this.busy) return;
      this.clear(); this.play(['cheer2', 'cheer3', 'cheer3', 'cheer3', 'cheer3', 'cheer3', 'cheer3', 'cheer3', 'cheer3', 'cheer3', 'cheer3', 'cheer2'], 150);
      if (line) this.say('', line, null, 1800);
      this.at(1900, () => this.frame('draw1'));
    }
    shake() {
      if (this.busy) return;
      this.clear(); this.frame('draw2'); this.el.classList.add('shake'); this.say('', 'Not yet!', null, 1100);
      this.at(1100, () => { this.el.classList.remove('shake'); this.frame('draw1'); });
    }
  }
  const callers = $$('.draw-stage').map((st) => new Caller(st));
  // Occasional friendly wave while waiting in the lobby.
  setInterval(() => {
    if (document.hidden || !S || S.phase !== 'lobby' || Math.random() > 0.35) return;
    callers.forEach((c) => c.el.offsetParent && c.wave(['Welcome!', 'Get ready!', 'Good luck!'][Math.floor(Math.random() * 3)]));
  }, 9000);

  // ═════════════════════════════════════════════════════════
  //  CONFETTI + FIREWORKS
  // ═════════════════════════════════════════════════════════
  const FX = (() => {
    const c = $('#fx-canvas'); const g = c.getContext('2d');
    let parts = [], rockets = [], until = 0, running = false, dpr = 1;
    const colors = ['#f5c542', '#ffe08a', '#2f7bff', '#ff3b5c', '#a26bff', '#1fc773', '#ff9f1c', '#ffffff'];
    function resize() { dpr = Math.min(2, devicePixelRatio || 1); c.width = innerWidth * dpr; c.height = innerHeight * dpr; }
    function confetti(n) {
      for (let i = 0; i < n; i++) parts.push({ kind: 'c', x: Math.random() * c.width, y: -20 * dpr - Math.random() * c.height * 0.5, vx: (Math.random() - 0.5) * 3 * dpr, vy: (Math.random() * 2 + 2) * dpr,
        w: (Math.random() * 8 + 5) * dpr, h: (Math.random() * 5 + 3) * dpr, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, col: colors[(Math.random() * colors.length) | 0], life: 1 });
    }
    function rocket() { rockets.push({ x: (0.15 + Math.random() * 0.7) * c.width, y: c.height, vy: -(Math.random() * 4 + 9) * dpr, ty: (0.15 + Math.random() * 0.35) * c.height, col: colors[(Math.random() * colors.length) | 0] }); }
    function explode(x, y, col) {
      const n = 70;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, sp = (Math.random() * 4 + 2) * dpr;
        parts.push({ kind: 'f', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, col: Math.random() < 0.3 ? '#ffffff' : col, life: 1, decay: 0.012 + Math.random() * 0.012 });
      }
      if (Math.random() < 0.6) Sound.ok() && Sound.noise(0.35, 0.16, 0, 600 + Math.random() * 900);
    }
    let lastRocket = 0;
    function frame(t) {
      g.clearRect(0, 0, c.width, c.height);
      if (t < until && t - lastRocket > 380 && !settings.reduceMotion) { rocket(); lastRocket = t; }
      if (t < until && Math.random() < 0.25) confetti(3);
      for (const r of rockets) { r.y += r.vy; r.vy *= 0.985; g.fillStyle = r.col; g.beginPath(); g.arc(r.x, r.y, 2.5 * dpr, 0, 7); g.fill(); if (r.y <= r.ty) { r.done = true; explode(r.x, r.y, r.col); } }
      rockets = rockets.filter((r) => !r.done);
      for (const p of parts) {
        if (p.kind === 'c') {
          p.x += p.vx + Math.sin(p.rot) * 0.6; p.y += p.vy; p.rot += p.vr;
          g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.col; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 1.3)) + 1); g.restore();
          if (p.y > c.height + 30) p.life = 0;
        } else {
          p.vy += 0.05 * dpr; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.life -= p.decay;
          g.globalAlpha = Math.max(0, p.life); g.fillStyle = p.col; g.beginPath(); g.arc(p.x, p.y, 2.2 * dpr, 0, 7); g.fill(); g.globalAlpha = 1;
        }
      }
      parts = parts.filter((p) => p.life > 0);
      if (t < until || parts.length || rockets.length) requestAnimationFrame(frame); else running = false;
    }
    addEventListener('resize', resize); resize();
    return {
      celebrate(ms = 5000) {
        resize(); until = performance.now() + ms; confetti(settings.reduceMotion ? 40 : 180);
        if (!running) { running = true; requestAnimationFrame(frame); }
      },
      stop() { until = 0; parts = []; rockets = []; },
    };
  })();

  // ═════════════════════════════════════════════════════════
  //  NETWORK
  // ═════════════════════════════════════════════════════════
  async function api(path, opts = {}) {
    const res = await fetch(API_BASE + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  class Connection {
    constructor(code, hello, handlers) {
      this.code = code; this.hello = hello; this.h = handlers;
      this.ws = null; this.stopped = false; this.attempt = 0; this.lastMsg = 0; this.timer = null; this.hb = null;
      this.onVis = () => { if (!document.hidden) this.ensure(); };
      this.onOnline = () => this.ensure(true);
      document.addEventListener('visibilitychange', this.onVis);
      addEventListener('online', this.onOnline);
      this.connect();
    }
    connect() {
      clearTimeout(this.timer);
      if (this.stopped) return;
      this.h.status('connecting');
      let ws;
      try { ws = new WebSocket(`${WS_BASE}/api/rooms/${this.code}/ws`); } catch { return this.retry(); }
      this.ws = ws;
      ws.onopen = () => { this.lastMsg = Date.now(); ws.send(JSON.stringify(this.hello)); };
      ws.onmessage = (e) => {
        this.lastMsg = Date.now();
        if (e.data === 'pong') return;
        let msg; try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.type === 'welcome') { this.attempt = 0; this.h.status('online'); }
        if (msg.type === 'error' && msg.fatal) this.stopped = true;
        this.h.message(msg);
      };
      ws.onclose = (e) => {
        if (this.ws !== ws) return;
        this.ws = null;
        if ([4001, 4003, 4004, 4005].includes(e.code)) this.stopped = true;
        if (this.stopped) { this.h.status('offline'); this.cleanup(); return; }
        this.h.status('offline');
        this.retry();
      };
      ws.onerror = () => { /* onclose follows */ };
      clearInterval(this.hb);
      this.hb = setInterval(() => {
        if (!this.ws || this.ws.readyState !== 1) return;
        if (Date.now() - this.lastMsg > 45000) { try { this.ws.close(); } catch { /* */ } return; }
        try { this.ws.send('ping'); } catch { /* */ }
      }, 15000);
    }
    retry() {
      if (this.stopped) return;
      const delay = Math.min(10000, 600 * 2 ** this.attempt++) + Math.random() * 400;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.connect(), delay);
    }
    ensure(force) {
      if (this.stopped) return;
      if (!this.ws || this.ws.readyState > 1) { this.attempt = 0; this.connect(); }
      else if (force && this.ws.readyState === 1) { try { this.ws.send('ping'); } catch { /* */ } }
    }
    send(obj) {
      if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(obj)); return true; }
      toast('Not connected — reconnecting…', 'warn');
      this.ensure();
      return false;
    }
    cleanup() {
      clearInterval(this.hb); clearTimeout(this.timer);
      document.removeEventListener('visibilitychange', this.onVis);
      removeEventListener('online', this.onOnline);
    }
    close() {
      this.stopped = true; this.cleanup();
      if (this.ws) { const w = this.ws; this.ws = null; try { w.close(1000, 'leave'); } catch { /* */ } }
    }
  }

  // ═════════════════════════════════════════════════════════
  //  APP STATE
  // ═════════════════════════════════════════════════════════
  let conn = null;
  let session = null;     // { code, role, token|hostToken, name }
  let S = null;           // last server state
  let clockOffset = 0;
  let shownBallCount = -1;
  let shownRound = -1;
  let lastTickSecond = null;
  let pendingSummary = null;
  let victoryTimer = null;

  // ── Navigation ────────────────────────────────────────────
  function show(id) {
    const cur = $('.screen.active');
    if (cur && cur.id === id) return;
    $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
    if (id === 'screen-menu') refreshResumeCard();
  }
  document.addEventListener('click', (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) { show(go.dataset.goto); return; }
    const act = e.target.closest('[data-action="leave"]');
    if (act) leaveToMenu();
  });

  async function leaveToMenu() {
    const ok = await confirmModal('Back to main menu?', session?.role === 'host'
      ? 'The room keeps running. You can return to the host dashboard from the main menu on this device.'
      : 'Your seat, card and score are kept. Rejoin anytime from the main menu on this device.', 'Leave', 'Stay');
    if (!ok) return;
    disconnect();
    show('screen-menu');
  }
  function disconnect() {
    if (conn) conn.close();
    conn = null; S = null; shownBallCount = -1; shownRound = -1;
  }

  // ── Pattern widgets ───────────────────────────────────────
  function miniPattern(key) {
    const p = PATTERNS[key] || PATTERNS.anyline;
    const on = new Set(p.on), alt = new Set(p.alt);
    return Array.from({ length: 25 }, (_, i) => `<i class="${on.has(i) ? 'on' : alt.has(i) ? 'alt' : ''}"></i>`).join('');
  }
  function buildPatternPicker(el, selected, onPick) {
    el.innerHTML = Object.keys(PATTERNS).map((k) => `<button type="button" class="pattern-opt${k === selected ? ' on' : ''}" data-p="${k}"><div class="mini-pattern">${miniPattern(k)}</div>${PATTERNS[k].label}</button>`).join('');
    el.onclick = (e) => {
      const b = e.target.closest('.pattern-opt');
      if (!b || b.disabled) return;
      onPick(b.dataset.p);
    };
  }
  function setPatternPicker(el, selected, disabled) {
    $$('.pattern-opt', el).forEach((b) => { b.classList.toggle('on', b.dataset.p === selected); b.disabled = !!disabled; });
  }
  function bindSegmented(el, onPick) {
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      onPick(b.dataset.val);
    });
  }
  const setSegmented = (el, val) => $$('button', el).forEach((b) => b.classList.toggle('on', b.dataset.val === String(val)));
  function rangeFill(input) {
    const pct = ((input.value - input.min) / (input.max - input.min)) * 100;
    input.style.setProperty('--fill', `${pct}%`);
  }

  // ═════════════════════════════════════════════════════════
  //  MENU / CREATE / JOIN / SETTINGS
  // ═════════════════════════════════════════════════════════
  function refreshResumeCard() {
    const entries = Object.entries(sessions).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
    const card = $('#resume-card');
    if (!entries.length) { card.classList.add('hidden'); return; }
    const [code, s] = entries[0];
    $('#resume-text').textContent = s.role === 'host' ? `Host of room ${code}` : `${s.name} · room ${code}`;
    card.dataset.code = code;
    card.classList.remove('hidden');
  }
  $('#btn-resume').onclick = async () => {
    const code = $('#resume-card').dataset.code;
    const s = sessions[code];
    if (!s) return refreshResumeCard();
    try {
      const info = await api(`/api/rooms/${code}`);
      if (!info.exists) throw new Error('gone');
    } catch {
      delete sessions[code]; saveSessions(); refreshResumeCard();
      return toast('That room no longer exists.', 'warn');
    }
    startSession({ code, ...s });
  };
  $('#btn-forget').onclick = () => {
    const code = $('#resume-card').dataset.code;
    delete sessions[code]; saveSessions(); refreshResumeCard();
  };

  // Create form
  const createState = { pattern: 'anyline', mode: 'manual', interval: 10 };
  buildPatternPicker($('#create-patterns'), createState.pattern, (p) => { createState.pattern = p; setPatternPicker($('#create-patterns'), p); });
  bindSegmented($('#create-mode'), (v) => { createState.mode = v; setSegmented($('#create-mode'), v); $('#create-interval').classList.toggle('disabled', v !== 'auto'); });
  bindSegmented($('#create-interval'), (v) => { createState.interval = Number(v); setSegmented($('#create-interval'), v); });
  $('#create-interval').classList.add('disabled');
  $('#create-max').addEventListener('input', (e) => { $('#max-players-out').textContent = e.target.value; rangeFill(e.target); });
  rangeFill($('#create-max'));

  $('#form-create').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#btn-create-room');
    btn.disabled = true; btn.textContent = 'CREATING…';
    try {
      const data = await api('/api/rooms', { method: 'POST', body: JSON.stringify({
        maxPlayers: Number($('#create-max').value), pattern: createState.pattern, mode: createState.mode, interval: createState.interval, allowLateJoin: $('#create-late').checked,
      }) });
      sessions[data.code] = { role: 'host', hostToken: data.hostToken, at: Date.now() };
      saveSessions();
      Sound.join();
      startSession({ code: data.code, ...sessions[data.code] });
    } catch (err) {
      toast(`Could not create room: ${err.message}`, 'error', 4000);
    } finally {
      btn.disabled = false; btn.textContent = 'CREATE ROOM';
    }
  });

  // Join form
  const codeInput = $('#join-code');
  let infoTimer = null;
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    clearTimeout(infoTimer);
    const info = $('#join-info'); info.className = 'join-info'; info.textContent = '';
    if (codeInput.value.length === 6) infoTimer = setTimeout(() => lookupRoom(codeInput.value), 250);
  });
  async function lookupRoom(code) {
    const info = $('#join-info');
    try {
      const r = await api(`/api/rooms/${code}`);
      if (!r.exists) { info.className = 'join-info bad'; info.textContent = 'No room with that code.'; return null; }
      const phase = { lobby: 'in the lobby', playing: 'round in progress', roundOver: 'between rounds', ended: 'game ended' }[r.phase];
      const full = r.players >= r.maxPlayers;
      info.className = `join-info ${full || r.phase === 'ended' ? 'bad' : 'ok'}`;
      info.textContent = `Room found · ${r.players}/${r.maxPlayers} players · ${phase}${r.phase === 'playing' && !r.allowLateJoin ? ' (late join off)' : ''}`;
      return r;
    } catch (err) {
      info.className = 'join-info bad'; info.textContent = `Can't reach the game server (${err.message}).`;
      return null;
    }
  }
  $('#form-join').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = codeInput.value.trim().toUpperCase();
    const name = $('#join-name').value.trim();
    if (code.length !== 6) return toast('Enter the 6-character room code.', 'warn');
    if (!name) return toast('Pick a nickname.', 'warn');
    const btn = $('#btn-join-room');
    btn.disabled = true;
    const info = await lookupRoom(code);
    btn.disabled = false;
    if (!info) return;
    if (!settings.nickname) { settings.nickname = name; saveSettings(); }
    const prev = sessions[code];
    const s = prev && prev.role === 'player' ? { ...prev, name: prev.name || name } : { role: 'player', token: randomToken(), name, at: Date.now() };
    sessions[code] = { ...s, at: Date.now() };
    saveSessions();
    startSession({ code, ...sessions[code] });
  });

  // Settings
  function applySettingsUI() {
    $('#set-sound').checked = settings.sound;
    $('#set-volume').value = settings.volume; rangeFill($('#set-volume'));
    $('#set-voice').checked = settings.voice;
    $('#set-hints').checked = settings.hints;
    $('#set-motion').checked = settings.reduceMotion;
    $('#set-name').value = settings.nickname;
    $('#btn-mute').textContent = settings.sound ? '🔊' : '🔇';
    document.body.classList.toggle('reduce-motion', settings.reduceMotion);
    if (!$('#join-name').value) $('#join-name').value = settings.nickname;
  }
  $('#set-sound').onchange = (e) => { settings.sound = e.target.checked; saveSettings(); applySettingsUI(); };
  $('#set-volume').oninput = (e) => { settings.volume = Number(e.target.value); rangeFill(e.target); Sound.setVolume(); saveSettings(); };
  $('#set-voice').onchange = (e) => { settings.voice = e.target.checked; saveSettings(); };
  $('#set-hints').onchange = (e) => { settings.hints = e.target.checked; saveSettings(); if (S) render(); };
  $('#set-motion').onchange = (e) => { settings.reduceMotion = e.target.checked; saveSettings(); applySettingsUI(); };
  $('#set-name').onchange = (e) => { settings.nickname = e.target.value.trim().slice(0, 16); saveSettings(); applySettingsUI(); };
  $('#btn-test-sound').onclick = () => { Sound.unlock(); Voice.unlock(); setTimeout(() => { Sound.drawing(); setTimeout(() => { Sound.ball(); speakBall(42); }, 1350); }, 60); };
  $('#btn-mute').onclick = () => { settings.sound = !settings.sound; saveSettings(); applySettingsUI(); if (!settings.sound && Voice.ok) Voice.stop(); toast(settings.sound ? 'Sound on' : 'Sound muted', 'info', 1200); };

  $('#sound-gate').onclick = () => { Sound.unlock(); Voice.unlock(); setTimeout(() => { Sound.join(); Voice.say('Sound on. Good luck!'); updateSoundGate(); }, 120); };

  // How-to patterns
  $('#howto-patterns').innerHTML = Object.keys(PATTERNS).map((k) => `<div><div class="mini-pattern">${miniPattern(k)}</div>${PATTERN_FULL[k]}</div>`).join('');

  // ═════════════════════════════════════════════════════════
  //  SESSION / MESSAGES
  // ═════════════════════════════════════════════════════════
  function startSession(s) {
    disconnect();
    session = s;
    store.set('bingo.last', s.code);
    history.replaceState(null, '', `${location.pathname}?room=${s.code}`);
    setText('.js-code', s.code);
    if (s.role === 'host') {
      show('screen-host');
      conn = new Connection(s.code, { type: 'hello', role: 'host', hostToken: s.hostToken }, { status: setConn, message: onMessage });
    } else {
      show('screen-lobby');
      conn = new Connection(s.code, { type: 'hello', role: 'player', token: s.token, name: s.name }, { status: setConn, message: onMessage });
    }
  }

  function setConn(status) {
    $$('.js-conn').forEach((el) => {
      el.classList.toggle('online', status === 'online');
      el.classList.toggle('offline', status === 'offline');
      $('span', el).textContent = status === 'online' ? 'Connected' : status === 'offline' ? 'Reconnecting…' : 'Connecting…';
    });
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'welcome':
        if (msg.role === 'player' && session) { session.name = msg.name; sessions[session.code] = { ...sessions[session.code], name: msg.name, at: Date.now() }; saveSessions(); }
        break;
      case 'state':
        applyState(msg.state);
        break;
      case 'event':
        onEvent(msg);
        break;
      case 'toast':
        toast(msg.message, msg.level === 'error' ? 'error' : msg.level === 'warn' ? 'warn' : 'info');
        if (msg.level !== 'info') Sound.error();
        break;
      case 'error':
        onFatal(msg);
        break;
    }
  }

  async function onFatal(msg) {
    const forget = ['KICKED', 'NAME_TAKEN', 'ROOM_FULL', 'GAME_ENDED', 'IN_PROGRESS', 'BAD_TOKEN', 'BAD_NAME', 'ROOM_NOT_FOUND', 'BAD_HOST_TOKEN'];
    const code = session?.code;
    if (forget.includes(msg.code) && code) { delete sessions[code]; saveSessions(); }
    disconnect();
    if (msg.code === 'REPLACED') {
      const again = await confirmModal('Opened somewhere else', msg.message, 'Play here', 'Main menu');
      if (again && code && sessions[code]) return startSession({ code, ...sessions[code] });
      show('screen-menu');
      return;
    }
    Sound.error();
    await confirmModal(msg.code === 'KICKED' ? 'Removed from room' : 'Could not join', msg.message, 'OK', null);
    show(msg.code === 'NAME_TAKEN' ? 'screen-join' : 'screen-menu');
    if (msg.code === 'NAME_TAKEN' && code) { codeInput.value = code; $('#join-name').select(); }
  }

  function onEvent(ev) {
    const isHost = session?.role === 'host';
    switch (ev.kind) {
      case 'joined': Sound.join(); toast(`${ev.name} joined`, 'ok', 1800); break;
      case 'left': toast(`${ev.name} was removed`, 'warn', 1800); break;
      case 'roundStart': runCountdown(); callers.forEach((c) => c.wave("Let's play!")); break;
      case 'paused': toast('⏸ Game paused', 'warn', 1600); break;
      case 'resumed': toast('▶ Game resumed', 'ok', 1600); break;
      case 'allDrawn': toast('All 75 balls have been drawn!', 'gold', 3000); break;
      case 'notYet': showNotYet(); callers.forEach((c) => c.shake()); break;
      case 'claim': if (isHost) { Sound.claim(); toast(`${ev.name} called BINGO — ${ev.valid ? `VALID ✓ (#${ev.place})` : 'not valid ✗'}`, ev.valid ? 'ok' : 'error', 2600); } break;
      case 'winner': showVictory(ev); callers.forEach((c) => c.cheer(ev.name)); break;
      case 'roundOver': queueSummary({ title: `Round ${ev.round} complete`, reason: ev.reason }); break;
      case 'newRound': hideOverlays(); toast(`Round ${ev.round} — new cards dealt!`, 'gold', 2400); Sound.join(); break;
      case 'restarted': hideOverlays(); toast('Game restarted — scores reset', 'gold', 2400); break;
      case 'gameEnded': queueSummary({ title: 'Final standings', reason: 'Thanks for playing BINGO ROYALE!', final: true }); break;
    }
  }

  // ═════════════════════════════════════════════════════════
  //  STATE → UI
  // ═════════════════════════════════════════════════════════
  function applyState(st) {
    const prev = S;
    S = st;
    clockOffset = st.now - Date.now();

    // Ball reveal animation when exactly one new ball arrives.
    const roundChanged = st.round !== shownRound || (prev && prev.phase !== st.phase && st.phase === 'lobby');
    if (roundChanged || shownBallCount < 0 || st.drawn.length < shownBallCount) {
      shownBallCount = st.drawn.length; shownRound = st.round;
      setCurrentBall(st.drawn[st.drawn.length - 1], false);
    } else if (st.drawn.length === shownBallCount + 1) {
      shownBallCount = st.drawn.length;
      const n = st.drawn[st.drawn.length - 1];
      machines.forEach((m) => m.burst());
      callers.forEach((c) => c.draw(n));
      Sound.drawing();
      // The current-ball reveal, chime and voice land when the caller holds the ball up and calls it.
      setTimeout(() => { if (S && S.drawn[S.drawn.length - 1] === n) { setCurrentBall(n, true); Sound.ball(); speakBall(n); renderBoards(); } }, CALL_AT);
    } else if (st.drawn.length !== shownBallCount) {
      shownBallCount = st.drawn.length;
      setCurrentBall(st.drawn[st.drawn.length - 1], false);
    }

    if (session?.role === 'host') show('screen-host');
    else show(st.phase === 'lobby' ? 'screen-lobby' : 'screen-game');
    render();
  }

  function setCurrentBall(n, animate) {
    $$('.js-current-ball').forEach((el) => {
      el.className = 'current-ball js-current-ball';
      if (!n) { el.classList.add('empty'); $('.cb-letter', el).textContent = ''; $('.cb-num', el).textContent = '–'; return; }
      el.classList.add(letterFor(n));
      $('.cb-letter', el).textContent = letterFor(n);
      $('.cb-num', el).textContent = n;
      if (animate && !settings.reduceMotion) { void el.offsetWidth; el.classList.add('pop'); }
    });
  }

  function displayedDrawn() {
    // While a reveal animation is pending, hide the newest ball from boards for suspense.
    if (!S) return [];
    return S.drawn.slice(0, Math.min(S.drawn.length, shownBallCount));
  }

  function render() {
    if (!S) return;
    const st = S;
    setText('.js-round', st.round);
    setText('.js-pattern-name', PATTERN_FULL[st.settings.pattern]);
    $$('.js-pattern-mini').forEach((el) => { const html = miniPattern(st.settings.pattern); if (el.dataset.p !== st.settings.pattern) { el.innerHTML = html; el.dataset.p = st.settings.pattern; } });
    setText('.js-remaining', st.remaining);
    setText('.js-drawn-count', st.drawn.length);
    setText('.js-player-count', st.players.length);
    setText('.js-max', st.settings.maxPlayers);
    machines.forEach((m) => m.setRemaining(st.phase === 'lobby' ? 75 : st.remaining));

    // Status pill
    const statusText = st.phase === 'lobby' ? 'Lobby' : st.phase === 'playing' ? (st.paused ? '⏸ Paused' : st.settings.mode === 'auto' ? '● Live · Auto' : '● Live') : st.phase === 'roundOver' ? 'Round over' : 'Game over';
    $$('.js-status').forEach((el) => {
      el.textContent = statusText + (!st.isHost && !st.hostOnline ? ' · host away' : '');
      el.classList.toggle('live', st.phase === 'playing' && !st.paused);
      el.classList.toggle('paused', st.phase === 'playing' && st.paused);
    });

    renderBoards();
    renderLeaderboards();
    if (st.isHost) renderHost(); else renderPlayer();
    updateCountdown();
  }

  // Called-number board + recent strip
  function renderBoards() {
    if (!S) return;
    const drawn = displayedDrawn();
    const set = new Set(drawn);
    const latest = drawn[drawn.length - 1];
    $$('.js-called-board').forEach((board) => {
      if (!board.dataset.built) {
        let html = '';
        LETTERS.forEach((L, r) => {
          html += `<div class="row-head ${L}">${L}</div>`;
          for (let i = 1; i <= 15; i++) { const n = r * 15 + i; html += `<div class="num" data-n="${n}">${n}</div>`; }
        });
        board.innerHTML = html; board.dataset.built = '1';
      }
      $$('.num', board).forEach((el) => { const n = +el.dataset.n; el.classList.toggle('on', set.has(n)); el.classList.toggle('latest', n === latest); });
    });
    const recent = drawn.slice(-7).reverse();
    $$('.js-recent').forEach((el) => {
      const sig = recent.join(',');
      if (el.dataset.sig === sig) return;
      const isNew = recent.length && (el.dataset.sig || '').split(',')[0] !== String(recent[0]);
      $('.tube-balls', el).innerHTML = recent.map((n, i) => ballHTML(n, i === 0 && isNew && el.dataset.sig !== undefined ? 'new' : '')).join('');
      el.dataset.sig = sig;
    });
  }

  // Leaderboard with FLIP reorder animation
  const prevScores = new Map();
  function renderLeaderboards() {
    const st = S;
    const ranked = [...st.players].sort((a, b) => b.score - a.score || (a.wonPlace || 99) - (b.wonPlace || 99) || a.name.localeCompare(b.name));
    const meId = st.me?.id;
    const boards = [...$$('.js-leaderboard')];
    for (const ol of boards) {
      const before = new Map($$('li', ol).map((li) => [li.dataset.id, li.getBoundingClientRect().top]));
      const existing = new Map($$('li', ol).map((li) => [li.dataset.id, li]));
      const frag = [];
      ranked.forEach((p, i) => {
        let li = existing.get(p.id);
        if (!li) { li = document.createElement('li'); li.dataset.id = p.id; li.innerHTML = '<span class="rank"></span><span class="avatar"></span><span class="lb-name"></span><span class="lb-score"></span>'; }
        existing.delete(p.id);
        li.classList.toggle('me', p.id === meId);
        li.classList.toggle('off', !p.connected);
        $('.rank', li).textContent = i + 1;
        const av = $('.avatar', li); av.textContent = p.name[0]?.toUpperCase() || '?'; av.style.background = `hsl(${hueOf(p.name)} 70% 50%)`;
        $('.lb-name', li).innerHTML = `${esc(p.name)}${p.wonPlace ? ` <small>#${p.wonPlace}</small>` : ''}`;
        const sc = $('.lb-score', li);
        if (sc.textContent !== String(p.score)) {
          const old = prevScores.get(p.id);
          sc.textContent = p.score;
          if (old !== undefined && old !== p.score) { sc.classList.remove('bump'); void sc.offsetWidth; sc.classList.add('bump'); }
        }
        frag.push(li);
      });
      existing.forEach((li) => li.remove());
      frag.forEach((li) => ol.appendChild(li));
      if (!ranked.length) ol.innerHTML = '<li><span></span><span></span><span class="lb-name" style="color:var(--muted)">No players yet</span><span></span></li>';
      if (!settings.reduceMotion) {
        frag.forEach((li) => {
          const b = before.get(li.dataset.id);
          if (b === undefined) return;
          const dy = b - li.getBoundingClientRect().top;
          if (!dy) return;
          li.style.transition = 'none'; li.style.transform = `translateY(${dy}px)`;
          requestAnimationFrame(() => { li.style.transition = ''; li.style.transform = ''; });
        });
      }
    }
    st.players.forEach((p) => prevScores.set(p.id, p.score));
  }

  function playerListHTML(players, { host = false, meId = null } = {}) {
    if (!players.length) return '<li class="empty">Waiting for players to join…</li>';
    return players.map((p) => `
      <li data-id="${p.id}">
        <span class="dot${p.connected ? '' : ' off'}" title="${p.connected ? 'Online' : 'Offline'}"></span>
        <span class="avatar" style="background:hsl(${hueOf(p.name)} 70% 50%)">${esc(p.name[0]?.toUpperCase() || '?')}</span>
        <span class="pl-name">${esc(p.name)}</span>
        ${p.id === meId ? '<span class="you-tag">YOU</span>' : ''}
        ${p.wonPlace ? `<span class="win-tag">#${p.wonPlace}</span>` : ''}
        <span class="pl-meta">${p.connected ? `${p.score} pts` : 'offline'}</span>
        ${host ? `<button class="kick" data-kick="${p.id}" data-name="${esc(p.name)}" title="Remove player">✕</button>` : ''}
      </li>`).join('');
  }

  // ── Player views ──────────────────────────────────────────
  let cardSig = '';
  function renderPlayer() {
    const st = S, me = st.me;
    if (!me) return;
    setText('.js-myname', me.name);
    setText('.js-myscore', me.score);
    $$('.js-avatar').forEach((a) => { a.textContent = me.name[0]?.toUpperCase(); a.style.background = `hsl(${hueOf(me.name)} 70% 50%)`; });

    if (st.phase === 'lobby') {
      $('#lobby-players').innerHTML = playerListHTML(st.players, { meId: me.id });
      renderCard($('#lobby-card'), me, true);
      $('.lobby-title').textContent = st.players.length < st.minPlayers ? `Waiting for ${st.minPlayers - st.players.length} more player${st.minPlayers - st.players.length > 1 ? 's' : ''}…` : 'Waiting for the host to start…';
      return;
    }
    renderCard($('#game-card'), me, false);

    const btn = $('#btn-bingo');
    const canClaim = st.phase === 'playing' && !me.wonPlace;
    btn.disabled = !canClaim;
    btn.classList.toggle('ready', canClaim && settings.hints && hasPattern(me));
    const won = $('.js-won');
    if (me.wonPlace) { won.classList.remove('hidden'); won.textContent = `🏆 You finished #${me.wonPlace} this round (+${st.players.find((p) => p.id === me.id)?.roundPoints || 0} pts)`; }
    else if (st.phase === 'roundOver') { won.classList.remove('hidden'); won.textContent = 'Round over — waiting for the host to start the next round'; }
    else if (st.phase === 'ended') { won.classList.remove('hidden'); won.textContent = 'Game over — thanks for playing!'; }
    else won.classList.add('hidden');
  }

  function hasPattern(me) {
    const called = new Set(S.drawn);
    const ok = (i) => i === 12 || (me.marks[i] && called.has(me.card[i]));
    return PATTERNS[S.settings.pattern].sets.some((set) => set.every(ok));
  }

  function renderCard(el, me, preview) {
    const sig = me.card.join(',');
    if (el.dataset.sig !== sig) {
      let html = LETTERS.map((L) => `<div class="card-head ${L}">${L}</div>`).join('');
      me.card.forEach((n, i) => {
        html += i === 12
          ? '<div class="cell free marked"><span class="star">★</span><span>FREE</span></div>'
          : `<button class="cell" data-i="${i}" ${preview ? 'tabindex="-1"' : ''}><span>${n}</span></button>`;
      });
      el.innerHTML = html;
      el.dataset.sig = sig;
    }
    const called = new Set(displayedDrawn());
    const winLine = new Set(me.winLine || []);
    $$('.cell[data-i]', el).forEach((c) => {
      const i = +c.dataset.i;
      const was = c.classList.contains('marked');
      c.classList.toggle('marked', !!me.marks[i]);
      if (!was && me.marks[i] && !preview) { c.classList.remove('just'); void c.offsetWidth; c.classList.add('just'); }
      c.classList.toggle('callable', !preview && settings.hints && S.phase === 'playing' && called.has(me.card[i]));
      c.classList.toggle('winline', winLine.has(i));
    });
    el.classList.toggle('disabled', S.phase !== 'playing');
  }

  $('#game-card').addEventListener('click', (e) => {
    const c = e.target.closest('.cell[data-i]');
    if (!c || !S || !S.me) return;
    if (S.phase !== 'playing') return toast('Wait for the round to start.', 'warn', 1500);
    const i = +c.dataset.i;
    const n = S.me.card[i];
    const marked = !!S.me.marks[i];
    if (!marked && !S.drawn.includes(n)) {
      c.classList.remove('shake'); void c.offsetWidth; c.classList.add('shake');
      Sound.error();
      return toast(`${letterFor(n)} ${n} hasn't been called yet`, 'warn', 1400);
    }
    S.me.marks[i] = !marked; // optimistic
    if (!marked) { Sound.mark(); if (navigator.vibrate) navigator.vibrate(12); } else Sound.unmark();
    renderPlayer();
    conn?.send({ type: 'mark', index: i, marked: !marked });
  });

  $('#btn-bingo').addEventListener('click', () => {
    if (!S || S.phase !== 'playing') return;
    const btn = $('#btn-bingo');
    btn.disabled = true;
    Sound.claim();
    if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
    conn?.send({ type: 'bingo' });
    setTimeout(() => { if (S) renderPlayer(); }, 2600);
  });

  // ── Host views ────────────────────────────────────────────
  let hostBound = false;
  function bindHost() {
    if (hostBound) return;
    hostBound = true;
    const send = (o) => conn?.send(o);
    const confirmCmd = {
      restart: ['Restart the whole game?', 'All scores and round history will be reset to zero and new cards will be dealt.', 'Restart'],
      endGame: ['End the game?', 'The final leaderboard will be shown to everyone. You can still restart afterwards.', 'End game'],
      endRound: ['End this round?', 'No more Bingo claims will be accepted for this round.', 'End round'],
      nextRound: ['Start the next round?', 'Everyone gets a new card. Scores are kept. You can change the pattern before pressing START.', 'Next round'],
    };
    $$('#screen-host [data-cmd]').forEach((b) => b.addEventListener('click', async () => {
      const cmd = b.dataset.cmd;
      if (confirmCmd[cmd] && !(cmd === 'nextRound' && S?.phase === 'roundOver')) {
        const [t, x, ok] = confirmCmd[cmd];
        if (!(await confirmModal(t, x, ok))) return;
      }
      send({ type: cmd });
    }));
    // Floating controls drawer: hover on desktop, tap the gold tab on touch screens, pin to keep open.
    const drawer = $('#host-drawer');
    if (store.get('bingo.drawerPinned', false)) drawer.classList.add('pinned');
    $('#drawer-tab').onclick = () => drawer.classList.toggle('open');
    $('#drawer-pin').onclick = (e) => { e.stopPropagation(); const on = drawer.classList.toggle('pinned'); store.set('bingo.drawerPinned', on); if (!on) { drawer.classList.remove('open'); document.activeElement?.blur(); } };
    document.addEventListener('pointerdown', (e) => { if (drawer.classList.contains('open') && !drawer.contains(e.target) && !e.target.closest('#modal')) drawer.classList.remove('open'); });
    $('#hc-auto').onclick = () => send({ type: 'settings', settings: { mode: S?.settings.mode === 'auto' ? 'manual' : 'auto' } });
    bindSegmented($('#hc-interval'), (v) => send({ type: 'settings', settings: { interval: Number(v) } }));
    buildPatternPicker($('#host-patterns'), 'anyline', (p) => send({ type: 'settings', settings: { pattern: p } }));
    const mx = $('#host-max');
    mx.addEventListener('input', () => { $('#host-max-out').textContent = mx.value; rangeFill(mx); });
    mx.addEventListener('change', () => send({ type: 'settings', settings: { maxPlayers: Number(mx.value) } }));
    $('#host-late').onchange = (e) => send({ type: 'settings', settings: { allowLateJoin: e.target.checked } });
    $('#host-players').addEventListener('click', async (e) => {
      const k = e.target.closest('[data-kick]');
      if (!k) return;
      if (await confirmModal(`Remove ${k.dataset.name}?`, 'They will be disconnected and cannot rejoin this room from that device.', 'Remove')) send({ type: 'kick', playerId: k.dataset.kick });
    });
    const link = () => `${location.origin}${location.pathname}?room=${session.code}`;
    $('#btn-copy-code').onclick = () => copy(session.code, 'Room code copied');
    $('#btn-copy-link').onclick = () => copy(link(), 'Invite link copied');
    if (navigator.share) {
      $('#btn-share').classList.remove('hidden');
      $('#btn-share').onclick = () => navigator.share({ title: 'Join my BINGO ROYALE game', text: `Room code ${session.code}`, url: link() }).catch(() => {});
    }
  }
  async function copy(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg, 'ok', 1500); }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast(msg, 'ok', 1500); } catch { toast(text, 'info', 5000); }
      ta.remove();
    }
  }

  function renderHost() {
    bindHost();
    const st = S;
    const playing = st.phase === 'playing';
    const enough = st.players.length >= st.minPlayers;
    $('#hc-start').disabled = !(st.phase === 'lobby' && enough);
    $('#hc-draw').disabled = !(playing && !st.paused && st.remaining > 0);
    $('#hq-draw').disabled = $('#hc-draw').disabled;
    $('#hq-start').disabled = $('#hc-start').disabled;
    $('#hq-start').classList.toggle('hidden', st.phase !== 'lobby');
    $('#hq-draw').classList.toggle('hidden', st.phase === 'lobby' || st.phase === 'ended');
    $('#hc-pause').disabled = !(playing && !st.paused);
    $('#hc-resume').disabled = !(playing && st.paused);
    $('#hc-endround').disabled = !playing;
    $('#hc-next').disabled = !(playing || st.phase === 'roundOver');
    $('#hc-end').disabled = st.phase === 'ended';
    const auto = st.settings.mode === 'auto';
    $('#hc-auto').classList.toggle('on', auto);
    $('#hc-auto b').textContent = auto ? `ON · ${st.settings.interval}s` : 'OFF';
    setSegmented($('#hc-interval'), st.settings.interval);
    $('#hc-interval').classList.toggle('disabled', !auto);
    setPatternPicker($('#host-patterns'), st.settings.pattern, playing);
    $('.js-pattern-lock').textContent = playing ? '🔒 locked during round' : '';
    const mx = $('#host-max');
    if (document.activeElement !== mx) { mx.value = st.settings.maxPlayers; $('#host-max-out').textContent = mx.value; rangeFill(mx); }
    $('#host-late').checked = st.settings.allowLateJoin;

    $('#host-players').innerHTML = playerListHTML(st.players, { host: true });
    $('.js-start-hint').textContent = st.phase === 'lobby'
      ? (enough ? `Ready! Press START GAME when everyone is in.` : 'Waiting for players to join. You can start as soon as one player is in.')
      : st.phase === 'roundOver' ? 'Round finished. Press NEXT ROUND to deal new cards.' : st.phase === 'ended' ? 'Game over. RESTART GAME to play again.' : '';

    // Claims log
    const claims = st.claims || [];
    $('#host-claims').innerHTML = claims.length ? claims.map((c) => `<li><span class="${c.valid ? 'ok' : 'bad'}">${c.valid ? '✓ VALID' : '✗ NOT YET'}</span> <b>${esc(c.name)}</b> <span class="t">ball ${c.balls} · ${new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span></li>`).join('') : '<li class="empty">No claims yet this round</li>';
    $('#host-history').innerHTML = st.history.length ? st.history.map((h) => `<li><div><b>Round ${h.round}</b> · ${PATTERN_FULL[h.pattern]} · ${h.balls} balls</div><div>${h.winners.length ? h.winners.map((w) => `#${w.place} ${esc(w.name)} (+${w.points})`).join(', ') : 'No winners'}</div></li>`).join('') : '<li class="empty">No completed rounds yet</li>';

    // Observer grid
    const called = new Set(displayedDrawn());
    const winLines = new Map(st.winners.map((w) => [w.playerId, w]));
    const obs = $('#observer-grid');
    if (!st.players.length) { obs.innerHTML = '<p class="hint">Player cards appear here as people join.</p>'; return; }
    obs.innerHTML = `<div class="obs-legend" style="grid-column:1/-1"><span><i style="background:var(--gold)"></i>Marked</span><span><i style="background:rgba(111,141,255,.5)"></i>Called, not marked</span><span><i style="background:rgba(255,255,255,.12)"></i>Not called</span></div>` +
      st.players.map((p) => {
        const cells = p.card.map((n, i) => {
          if (i === 12) return '<div class="c free">FREE</div>';
          const cls = p.marks[i] ? 'm' : called.has(n) ? 'called' : '';
          return `<div class="c ${cls}">${n}</div>`;
        }).join('');
        return `<div class="obs-card${p.wonPlace ? ' won' : ''}${p.connected ? '' : ' offline'}">
          <div class="obs-head"><span class="dot${p.connected ? '' : ' off'}"></span><span class="nm">${esc(p.name)}</span>${p.wonPlace ? `<span class="win-tag" style="background:var(--gold);color:#3a2400;border-radius:99px;padding:0 .5em;font-size:.7rem">#${p.wonPlace}</span>` : ''}<span class="mk">${p.markedCount}✓ · ${p.claims || 0}📣</span></div>
          <div class="obs-grid">${LETTERS.map((L) => `<div class="h">${L}</div>`).join('')}${cells}</div>
        </div>`;
      }).join('');
    void winLines;
  }

  // ── Countdown to next automatic draw ──────────────────────
  function updateCountdown() {
    const st = S;
    const show = st && st.phase === 'playing' && st.settings.mode === 'auto' && !st.paused && st.nextDrawAt;
    $$('.js-countdown').forEach((el) => {
      el.classList.toggle('hidden', !show);
      if (!show) return;
      const msLeft = Math.max(0, st.nextDrawAt - (Date.now() + clockOffset));
      const total = st.drawn.length === 0 ? 4000 : st.settings.interval * 1000;
      const sec = Math.ceil(msLeft / 1000);
      $('.cd-text', el).textContent = sec;
      $('.cd-bar', el).style.strokeDashoffset = String(97.4 * (1 - Math.min(1, msLeft / total)));
      el.classList.toggle('urgent', sec <= 3 && sec > 0);
    });
    if (show) {
      const sec = Math.ceil(Math.max(0, st.nextDrawAt - (Date.now() + clockOffset)) / 1000);
      if (sec <= 3 && sec > 0 && sec !== lastTickSecond && st.drawn.length > 0) { lastTickSecond = sec; Sound.tick(); }
    }
  }
  setInterval(() => { if (S) updateCountdown(); }, 250);

  // ═════════════════════════════════════════════════════════
  //  OVERLAYS
  // ═════════════════════════════════════════════════════════
  function runCountdown() {
    const ov = $('#overlay-countdown'), big = $('.cd-big', ov);
    hideOverlays();
    ov.classList.remove('hidden');
    const steps = ['3', '2', '1', 'GO!'];
    steps.forEach((s, i) => setTimeout(() => {
      big.textContent = s; big.classList.remove('go'); void big.offsetWidth; big.classList.add('go');
      if (i < 3) Sound.tick(); else Sound.go();
    }, i * 750));
    setTimeout(() => ov.classList.add('hidden'), steps.length * 750 + 350);
  }

  let notYetTimer = null;
  function showNotYet() {
    Sound.error();
    if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
    const ov = $('#overlay-notyet');
    ov.classList.remove('hidden');
    const box = $('.notyet-box', ov);
    box.style.animation = 'none'; void box.offsetWidth; box.style.animation = '';
    clearTimeout(notYetTimer);
    notYetTimer = setTimeout(() => ov.classList.add('hidden'), 1850);
  }

  function showVictory(ev) {
    const me = S?.me;
    const mine = me && ev.playerId === me.id;
    const ov = $('#overlay-victory');
    $('.victory-title', ov).textContent = 'BINGO!';
    $('.victory-name', ov).textContent = mine ? 'YOU WIN!' : ev.name;
    $('.victory-sub', ov).textContent = `${ordinal(ev.place)} place · +${ev.points} points`;
    $('.victory-crown', ov).textContent = ev.place === 1 ? '👑' : ev.place === 2 ? '🥈' : ev.place === 3 ? '🥉' : '🎉';
    ov.classList.remove('hidden');
    Sound.win();
    FX.celebrate(mine ? 6000 : 3500);
    clearTimeout(victoryTimer);
    victoryTimer = setTimeout(closeVictory, mine ? 7000 : 4200);
  }
  function closeVictory() {
    clearTimeout(victoryTimer);
    $('#overlay-victory').classList.add('hidden');
    FX.stop();
    if (pendingSummary) { const p = pendingSummary; pendingSummary = null; setTimeout(() => showSummary(p), 250); }
  }
  $('#btn-victory-close').onclick = closeVictory;

  function queueSummary(info) {
    if (!$('#overlay-victory').classList.contains('hidden')) pendingSummary = info;
    else setTimeout(() => showSummary(info), 300);
  }
  function showSummary(info) {
    if (!S) return;
    const ov = $('#overlay-summary');
    $('.summary-title', ov).textContent = info.title;
    $('.summary-reason', ov).textContent = info.reason || '';
    const ranked = [...S.players].sort((a, b) => b.score - a.score);
    $('.js-summary-board', ov).innerHTML = ranked.map((p, i) => `<li class="${p.id === S.me?.id ? 'me' : ''}"><span class="rank">${i + 1}</span><span class="avatar" style="background:hsl(${hueOf(p.name)} 70% 50%)">${esc(p.name[0]?.toUpperCase() || '?')}</span><span class="lb-name">${esc(p.name)}${p.wonPlace ? ` <small>#${p.wonPlace} this round</small>` : ''}</span><span class="lb-score">${p.score}</span></li>`).join('') || '<li>No players</li>';
    ov.classList.remove('hidden');
    if (info.final) { Sound.win(); FX.celebrate(3000); }
  }
  $('#btn-summary-close').onclick = () => $('#overlay-summary').classList.add('hidden');
  function hideOverlays() {
    ['#overlay-summary', '#overlay-victory', '#overlay-notyet'].forEach((s) => $(s).classList.add('hidden'));
    FX.stop(); pendingSummary = null;
  }
  const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');

  // ═════════════════════════════════════════════════════════
  //  PWA
  // ═════════════════════════════════════════════════════════
  let deferredInstall = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; $('#btn-install').classList.remove('hidden'); });
  $('#btn-install').onclick = async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null; $('#btn-install').classList.add('hidden');
  };
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  // ═════════════════════════════════════════════════════════
  //  BOOT
  // ═════════════════════════════════════════════════════════
  applySettingsUI();
  refreshResumeCard();
  const urlCode = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (urlCode.length === 6) {
    if (sessions[urlCode]) {
      // Returning to a room on this device (refresh / reopen): reconnect straight away.
      startSession({ code: urlCode, ...sessions[urlCode] });
    } else {
      codeInput.value = urlCode;
      show('screen-join');
      lookupRoom(urlCode);
      setTimeout(() => $('#join-name').focus(), 300);
    }
  }
  window.__bingo = { get state() { return S; }, get session() { return session; }, callers }; // handy for debugging
})();
