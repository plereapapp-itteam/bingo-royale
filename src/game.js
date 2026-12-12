// ─────────────────────────────────────────────────────────────
//  BINGO ROYALE — pure game rules (no Cloudflare APIs here)
// ─────────────────────────────────────────────────────────────

export const LETTERS = ['B', 'I', 'N', 'G', 'O'];
export const FREE_INDEX = 12;
export const MIN_PLAYERS = 1; // no minimum: a round can start as soon as one player has joined
export const MAX_PLAYERS = 40;
export const INTERVALS = [5, 10, 15, 20];
export const POINTS = [100, 70, 50]; // 4th place onward = 25
export const OTHER_POINTS = 25;

export const letterFor = (n) => LETTERS[Math.floor((n - 1) / 15)];

// Winning patterns. Each pattern is a list of index-sets; completing ANY set wins.
const ROWS = [0, 1, 2, 3, 4].map((r) => [0, 1, 2, 3, 4].map((c) => r * 5 + c));
const COLS = [0, 1, 2, 3, 4].map((c) => [0, 1, 2, 3, 4].map((r) => r * 5 + c));
const DIAGS = [[0, 6, 12, 18, 24], [4, 8, 12, 16, 20]];

export const PATTERNS = {
  anyline:    { label: 'Any Line',           sets: [...ROWS, ...COLS, ...DIAGS] },
  horizontal: { label: 'Horizontal Line',    sets: ROWS },
  vertical:   { label: 'Vertical Line',      sets: COLS },
  diagonal:   { label: 'Diagonal Line',      sets: DIAGS },
  corners:    { label: 'Four Corners',       sets: [[0, 4, 20, 24]] },
  blackout:   { label: 'Full Card / Blackout', sets: [Array.from({ length: 25 }, (_, i) => i)] },
};

export function randomInt(max) {
  // Unbiased integer in [0, max)
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let x;
  do { crypto.getRandomValues(buf); x = buf[0]; } while (x >= limit);
  return x % max;
}

export function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function randomToken(bytes = 16) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion
export function randomRoomCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}
export const ROOM_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

/** Card is a flat array of 25 numbers, index = row*5 + col. Centre is 0 (FREE). */
export function generateCard() {
  const card = new Array(25);
  for (let c = 0; c < 5; c++) {
    const pool = shuffle(Array.from({ length: 15 }, (_, i) => c * 15 + i + 1)).slice(0, 5);
    for (let r = 0; r < 5; r++) card[r * 5 + c] = pool[r];
  }
  card[FREE_INDEX] = 0;
  return card;
}

/** Generates a card whose numbers differ from every card in `existing`. */
export function generateUniqueCard(existing) {
  const sigs = new Set(existing.map((c) => c.join(',')));
  for (let i = 0; i < 50; i++) {
    const card = generateCard();
    if (!sigs.has(card.join(','))) return card;
  }
  return generateCard(); // astronomically unlikely to get here
}

export function emptyMarks() {
  const m = new Array(25).fill(false);
  m[FREE_INDEX] = true;
  return m;
}

/**
 * Server-side verification. A cell counts only if it is the FREE space, or the
 * player marked it AND its number has really been called.
 * Returns the winning index-set, or null.
 */
export function findWin(patternKey, card, marks, calledSet) {
  const pattern = PATTERNS[patternKey];
  if (!pattern || !Array.isArray(card) || card.length !== 25) return null;
  const ok = (i) => i === FREE_INDEX || (marks[i] === true && calledSet.has(card[i]));
  for (const set of pattern.sets) if (set.every(ok)) return set;
  return null;
}

export function pointsForPlace(place) {
  return POINTS[place - 1] ?? OTHER_POINTS;
}

export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
}
