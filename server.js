import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scrypt = promisify(crypto.scrypt);

// ---------------------------------------------------------------------------
// Konfiguration (alles über Umgebungsvariablen änderbar)
// ---------------------------------------------------------------------------
const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'gutscheine.db');
// Wenn gesetzt, braucht man diesen Code, um sich zu registrieren.
const INVITE_CODE = (process.env.INVITE_CODE || '').trim();
const SESSION_MS = 30 * 24 * 60 * 60 * 1000; // 30 Tage eingeloggt bleiben
const COLORS = ['peach', 'mint', 'sky', 'lemon', 'lilac', 'rose'];

// ---------------------------------------------------------------------------
// Datenbank
// ---------------------------------------------------------------------------
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS vouchers (
    id           INTEGER PRIMARY KEY,
    from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title        TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    fine_print   TEXT NOT NULL DEFAULT '',
    emoji        TEXT NOT NULL DEFAULT '🎁',
    color        TEXT NOT NULL DEFAULT 'peach',
    uses_total   INTEGER NOT NULL DEFAULT 1,  -- 0 = unbegrenzt
    valid_until  TEXT,                        -- YYYY-MM-DD oder NULL
    seen_at      TEXT,
    created_at   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS redemptions (
    id          INTEGER PRIMARY KEY,
    voucher_id  INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
    redeemed_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_vouchers_to   ON vouchers(to_user_id);
  CREATE INDEX IF NOT EXISTS idx_vouchers_from ON vouchers(from_user_id);
  CREATE INDEX IF NOT EXISTS idx_redemptions_v ON redemptions(voucher_id);
`);

const VOUCHER_SELECT = `
  SELECT v.*, fu.display_name AS from_name, tu.display_name AS to_name,
         (SELECT COUNT(*) FROM redemptions r WHERE r.voucher_id = v.id) AS used
  FROM vouchers v
  JOIN users fu ON fu.id = v.from_user_id
  JOIN users tu ON tu.id = v.to_user_id`;

const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  insertUser: db.prepare('INSERT INTO users (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)'),
  otherUsers: db.prepare('SELECT id, username, display_name FROM users WHERE id != ? ORDER BY display_name COLLATE NOCASE'),
  userById: db.prepare('SELECT id FROM users WHERE id = ?'),

  insertSession: db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare(`
    SELECT u.id, u.username, u.display_name FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

  received: db.prepare(`${VOUCHER_SELECT} WHERE v.to_user_id = ? ORDER BY v.created_at DESC`),
  sent: db.prepare(`${VOUCHER_SELECT} WHERE v.from_user_id = ? ORDER BY v.created_at DESC`),
  voucherById: db.prepare(`${VOUCHER_SELECT} WHERE v.id = ?`),
  markSeen: db.prepare('UPDATE vouchers SET seen_at = ? WHERE to_user_id = ? AND seen_at IS NULL'),
  newCount: db.prepare('SELECT COUNT(*) AS n FROM vouchers WHERE to_user_id = ? AND seen_at IS NULL'),
  insertVoucher: db.prepare(`
    INSERT INTO vouchers (from_user_id, to_user_id, title, description, fine_print, emoji, color, uses_total, valid_until, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  deleteVoucher: db.prepare('DELETE FROM vouchers WHERE id = ?'),

  redemptionsFor: db.prepare('SELECT redeemed_at FROM redemptions WHERE voucher_id = ? ORDER BY redeemed_at DESC'),
  insertRedemption: db.prepare('INSERT INTO redemptions (voucher_id, redeemed_at) VALUES (?, ?)'),
};

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------
const nowIso = () => new Date().toISOString();

/** Heutiges Datum (Serverzeit) als YYYY-MM-DD */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const clean = (v) => (typeof v === 'string' ? v.trim() : '');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

function getCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

const isHttps = (req) => req.secure || req.headers['x-forwarded-proto'] === 'https';

function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  q.insertSession.run(token, userId, Date.now() + SESSION_MS);
  res.cookie('sid', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(req),
    maxAge: SESSION_MS,
    path: '/',
  });
}

const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name });

function serializeVoucher(v, { isNew = false } = {}) {
  const unlimited = v.uses_total === 0;
  const usesLeft = unlimited ? null : Math.max(0, v.uses_total - v.used);
  const expired = !!v.valid_until && v.valid_until < today();
  let status = 'open';
  if (!unlimited && usesLeft === 0) status = 'redeemed';
  else if (expired) status = 'expired';

  return {
    id: v.id,
    from: { id: v.from_user_id, displayName: v.from_name },
    to: { id: v.to_user_id, displayName: v.to_name },
    title: v.title,
    description: v.description,
    finePrint: v.fine_print,
    emoji: v.emoji,
    color: v.color,
    usesTotal: v.uses_total,
    usesLeft,
    used: v.used,
    validUntil: v.valid_until,
    status,
    isNew,
    createdAt: v.created_at,
    redemptions: q.redemptionsFor.all(v.id).map((r) => r.redeemed_at),
  };
}

// Simples Rate-Limit gegen Passwort-Raten (pro IP, im Speicher)
const attempts = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  let entry = attempts.get(req.ip);
  if (!entry || entry.reset < now) {
    entry = { count: 0, reset: now + 10 * 60 * 1000 };
    attempts.set(req.ip, entry);
  }
  if (++entry.count > 20) {
    return res.status(429).json({ error: 'Zu viele Versuche. Mach kurz Pause und probier es später nochmal.' });
  }
  next();
}

// Aufräumen: abgelaufene Sessions und alte Rate-Limit-Einträge
function cleanup() {
  q.deleteExpiredSessions.run(Date.now());
  const now = Date.now();
  for (const [ip, e] of attempts) if (e.reset < now) attempts.delete(ip);
}
cleanup();
setInterval(cleanup, 60 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
const app = express();
if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self'; frame-ancestors 'none'",
  });
  next();
});

app.use(express.json({ limit: '20kb' }));

// Eingeloggten User laden (falls Cookie vorhanden)
app.use((req, res, next) => {
  const token = getCookie(req, 'sid');
  if (token) {
    const row = q.sessionUser.get(token, Date.now());
    if (row) req.user = publicUser(row);
  }
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Bitte zuerst einloggen.' });
  next();
}

// --- Auth -------------------------------------------------------------------

app.get('/api/me', (req, res) => {
  res.json({
    user: req.user || null,
    newCount: req.user ? q.newCount.get(req.user.id).n : 0,
    inviteRequired: !!INVITE_CODE,
  });
});

app.post('/api/register', rateLimit, async (req, res) => {
  const body = req.body || {};
  const username = clean(body.username).toLowerCase();
  const displayName = clean(body.displayName) || username;
  const password = typeof body.password === 'string' ? body.password : '';

  if (INVITE_CODE && clean(body.inviteCode) !== INVITE_CODE) {
    return res.status(403).json({ error: 'Der Einladungscode stimmt nicht.' });
  }
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
    return res.status(400).json({ error: 'Benutzername: 3–30 Zeichen, nur Buchstaben, Zahlen, Punkt, Binde- oder Unterstrich.' });
  }
  if (displayName.length > 40) {
    return res.status(400).json({ error: 'Der Anzeigename darf höchstens 40 Zeichen lang sein.' });
  }
  if (password.length < 6 || password.length > 200) {
    return res.status(400).json({ error: 'Das Passwort muss mindestens 6 Zeichen lang sein.' });
  }
  if (q.userByName.get(username)) {
    return res.status(409).json({ error: 'Diesen Benutzernamen gibt es schon.' });
  }

  const hash = await hashPassword(password);
  let userId;
  try {
    userId = Number(q.insertUser.run(username, displayName, hash, nowIso()).lastInsertRowid);
  } catch {
    return res.status(409).json({ error: 'Diesen Benutzernamen gibt es schon.' });
  }
  startSession(req, res, userId);
  res.status(201).json({ user: { id: userId, username, displayName }, newCount: 0 });
});

app.post('/api/login', rateLimit, async (req, res) => {
  const body = req.body || {};
  const username = clean(body.username).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  const user = username ? q.userByName.get(username) : null;

  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return res.status(401).json({ error: 'Benutzername oder Passwort stimmt nicht.' });
  }
  startSession(req, res, user.id);
  res.json({ user: publicUser(user), newCount: q.newCount.get(user.id).n });
});

app.post('/api/logout', (req, res) => {
  const token = getCookie(req, 'sid');
  if (token) q.deleteSession.run(token);
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
});

// --- Users ------------------------------------------------------------------

app.get('/api/users', requireAuth, (req, res) => {
  res.json({ users: q.otherUsers.all(req.user.id).map(publicUser) });
});

// --- Gutscheine -------------------------------------------------------------

app.get('/api/vouchers', requireAuth, (req, res) => {
  if (req.query.box === 'sent') {
    return res.json({ vouchers: q.sent.all(req.user.id).map((v) => serializeVoucher(v)) });
  }
  const rows = q.received.all(req.user.id);
  const vouchers = rows.map((v) => serializeVoucher(v, { isNew: !v.seen_at }));
  q.markSeen.run(nowIso(), req.user.id);
  res.json({ vouchers });
});

app.post('/api/vouchers', requireAuth, (req, res) => {
  const b = req.body || {};
  const toUserId = Number(b.toUserId);
  const title = clean(b.title);
  const description = clean(b.description);
  const finePrint = clean(b.finePrint);
  const emoji = clean(b.emoji) || '🎁';
  const color = COLORS.includes(b.color) ? b.color : 'peach';
  const usesTotal = Number(b.usesTotal ?? 1);
  const validUntil = clean(b.validUntil) || null;

  if (!Number.isInteger(toUserId) || !q.userById.get(toUserId)) {
    return res.status(400).json({ error: 'Für wen ist der Gutschein? Bitte jemanden auswählen.' });
  }
  if (toUserId === req.user.id) {
    return res.status(400).json({ error: 'Gutscheine an dich selbst? Netter Versuch. 😄' });
  }
  if (!title) return res.status(400).json({ error: 'Der Gutschein braucht einen Titel.' });
  if (title.length > 80) return res.status(400).json({ error: 'Der Titel darf höchstens 80 Zeichen lang sein.' });
  if (description.length > 600) return res.status(400).json({ error: 'Die Beschreibung darf höchstens 600 Zeichen lang sein.' });
  if (finePrint.length > 200) return res.status(400).json({ error: 'Das Kleingedruckte darf höchstens 200 Zeichen lang sein.' });
  if (emoji.length > 16) return res.status(400).json({ error: 'Bitte nur ein Emoji (oder zwei) verwenden.' });
  if (!Number.isInteger(usesTotal) || usesTotal < 0 || usesTotal > 99) {
    return res.status(400).json({ error: 'Anzahl Einlösungen: 1 bis 99 (oder unbegrenzt).' });
  }
  if (validUntil) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) || Number.isNaN(Date.parse(validUntil))) {
      return res.status(400).json({ error: 'Das Ablaufdatum ist ungültig.' });
    }
    if (validUntil < today()) {
      return res.status(400).json({ error: 'Das Ablaufdatum liegt in der Vergangenheit. Das wäre schon etwas gemein. 😅' });
    }
  }

  const id = Number(
    q.insertVoucher.run(req.user.id, toUserId, title, description, finePrint, emoji, color, usesTotal, validUntil, nowIso())
      .lastInsertRowid,
  );
  res.status(201).json({ voucher: serializeVoucher(q.voucherById.get(id)) });
});

app.post('/api/vouchers/:id/redeem', requireAuth, (req, res) => {
  const v = q.voucherById.get(Number(req.params.id));
  if (!v || v.to_user_id !== req.user.id) {
    return res.status(404).json({ error: 'Diesen Gutschein gibt es nicht (mehr).' });
  }
  if (v.uses_total !== 0 && v.used >= v.uses_total) {
    return res.status(400).json({ error: 'Dieser Gutschein ist schon aufgebraucht.' });
  }
  if (v.valid_until && v.valid_until < today()) {
    return res.status(400).json({ error: 'Dieser Gutschein ist leider abgelaufen. 😢' });
  }
  q.insertRedemption.run(v.id, nowIso());
  res.json({ voucher: serializeVoucher(q.voucherById.get(v.id)) });
});

app.delete('/api/vouchers/:id', requireAuth, (req, res) => {
  const v = q.voucherById.get(Number(req.params.id));
  if (!v || v.from_user_id !== req.user.id) {
    return res.status(404).json({ error: 'Diesen Gutschein gibt es nicht (mehr).' });
  }
  if (v.used > 0) {
    return res.status(400).json({ error: 'Der wurde schon eingelöst. Zurückziehen gilt nicht mehr! 😏' });
  }
  q.deleteVoucher.run(v.id);
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden.' }));

// --- Statische Dateien ------------------------------------------------------

app.use('/fonts/nunito', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'nunito'), { maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public')));

// Fehler immer als JSON zurückgeben
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ungültige Anfrage.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Das ist zu viel Text.' });
  console.error(err);
  res.status(500).json({ error: 'Da ist auf dem Server etwas schiefgelaufen.' });
});

app.listen(PORT, () => {
  console.log(`🎟️  Gutschein-Heftli läuft auf http://localhost:${PORT}`);
  if (INVITE_CODE) console.log('   Registrierung nur mit Einladungscode.');
});
