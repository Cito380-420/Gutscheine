// ==========================================================================
// Gutschein-Heftli – Backend als Cloudflare Worker
//
// - /api/*      → wird hier behandelt (JSON-API)
// - alles andere → statische Dateien aus public/ (via env.ASSETS)
// - Datenbank:   Cloudflare D1 (Binding "DB"); Tabellen werden automatisch angelegt
//
// Einstellungen (Cloudflare-Dashboard → Worker → Settings → Variables):
//   INVITE_CODE  (Secret, optional) – wenn gesetzt, braucht man ihn zum Registrieren
//   TIMEZONE     (optional, Standard Europe/Zurich) – für Ablaufdaten
// ==========================================================================

const SESSION_SECONDS = 30 * 24 * 60 * 60; // 30 Tage eingeloggt bleiben
const COLORS = ['peach', 'mint', 'sky', 'lemon', 'lilac', 'rose'];
const PBKDF2_ITERATIONS = 60000; // Workers erlauben max. 100'000; tiefer wegen CPU-Limit im Gratis-Plan
const MAX_BODY_BYTES = 20 * 1024;

// --------------------------------------------------------------------------
// Datenbank-Schema (wird einmal pro Worker-Instanz sichergestellt)
// --------------------------------------------------------------------------

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS vouchers (
    id           INTEGER PRIMARY KEY,
    from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title        TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    fine_print   TEXT NOT NULL DEFAULT '',
    emoji        TEXT NOT NULL DEFAULT '🎁',
    color        TEXT NOT NULL DEFAULT 'peach',
    uses_total   INTEGER NOT NULL DEFAULT 1,
    valid_until  TEXT,
    visible_from TEXT,
    seen_at      TEXT,
    created_at   TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS redemptions (
    id          INTEGER PRIMARY KEY,
    voucher_id      INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
    redeemed_at     TEXT NOT NULL,
    by_user_id      INTEGER,  -- wer eingelöst hat (NULL bei alten Einträgen = beschenkte Person)
    acknowledged_at TEXT      -- wann die andere Person das Popup weggeklickt hat
  )`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    ip       TEXT PRIMARY KEY,
    count    INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_vouchers_to ON vouchers(to_user_id)',
  'CREATE INDEX IF NOT EXISTS idx_vouchers_from ON vouchers(from_user_id)',
  'CREATE INDEX IF NOT EXISTS idx_redemptions_v ON redemptions(voucher_id)',
  'CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)',
];

// Spalten, die nach der ersten Version dazugekommen sind (für bestehende Datenbanken)
const ADDED_COLUMNS = [
  { table: 'vouchers', column: 'visible_from', type: 'TEXT' }, // YYYY-MM-DD: erst ab dann für Empfänger sichtbar
  { table: 'redemptions', column: 'by_user_id', type: 'INTEGER' },
  {
    table: 'redemptions',
    column: 'acknowledged_at',
    type: 'TEXT',
    // Alte Einlösungen gelten als schon gesehen, sonst gäbe es beim ersten Öffnen ein Popup für alles
    backfill: 'UPDATE redemptions SET acknowledged_at = redeemed_at WHERE acknowledged_at IS NULL',
  },
];

async function migrate(db) {
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
  for (const { table, column, type, backfill } of ADDED_COLUMNS) {
    const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
    if (!results.some((c) => c.name === column)) {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
      if (backfill) await db.prepare(backfill).run();
    }
  }
}

let schemaReady = null;
function ensureSchema(db) {
  if (!schemaReady) {
    schemaReady = migrate(db).catch((err) => {
      schemaReady = null; // beim nächsten Request nochmal versuchen
      throw err;
    });
  }
  return schemaReady;
}

/** SQL-Bedingung: Gutschein ist für die beschenkte Person schon sichtbar (Parameter: heutiges Datum) */
const VISIBLE = '(v.visible_from IS NULL OR v.visible_from <= ?)';

const VOUCHER_SELECT = `
  SELECT v.*, fu.display_name AS from_name, tu.display_name AS to_name,
         (SELECT COUNT(*) FROM redemptions r WHERE r.voucher_id = v.id) AS used
  FROM vouchers v
  JOIN users fu ON fu.id = v.from_user_id
  JOIN users tu ON tu.id = v.to_user_id`;

// --------------------------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...extraHeaders },
  });
}

const nowIso = () => new Date().toISOString();
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const clean = (v) => (typeof v === 'string' ? v.trim() : '');

/** Heutiges Datum in der eingestellten Zeitzone als YYYY-MM-DD */
function today(env) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: env.TIMEZONE || 'Europe/Zurich',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(hash)}`;
}

async function verifyPassword(password, stored) {
  const [scheme, iter, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'pbkdf2' || !saltHex || !hashHex) return false;
  const expected = fromHex(hashHex);
  const actual = await pbkdf2(password, fromHex(saltHex), Number(iter));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function getCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function sessionCookie(request, token, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function startSession(request, env, userId) {
  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').bind(token, userId, now + SESSION_SECONDS * 1000),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
  ]);
  return sessionCookie(request, token, SESSION_SECONDS);
}

async function readJson(request) {
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > MAX_BODY_BYTES) throw new HttpError(413, 'Das ist zu viel Text.');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'Das ist zu viel Text.');
  if (!text) return {};
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? body : {};
  } catch {
    throw new HttpError(400, 'Ungültige Anfrage.');
  }
}

/** Einfaches Rate-Limit gegen Passwort-Raten: 20 Versuche pro 10 Minuten und IP */
async function checkRateLimit(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  const row = await env.DB.prepare(`
    INSERT INTO login_attempts (ip, count, reset_at) VALUES (?, 1, ?)
    ON CONFLICT(ip) DO UPDATE SET
      count    = CASE WHEN reset_at < ? THEN 1 ELSE count + 1 END,
      reset_at = CASE WHEN reset_at < ? THEN excluded.reset_at ELSE reset_at END
    RETURNING count`).bind(ip, now + 10 * 60 * 1000, now, now).first();
  if (row.count > 20) {
    throw new HttpError(429, 'Zu viele Versuche. Mach kurz Pause und probier es später nochmal.');
  }
}

const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name });

function serializeVoucher(v, env, redemptions = [], { isNew = false } = {}) {
  const unlimited = v.uses_total === 0;
  const usesLeft = unlimited ? null : Math.max(0, v.uses_total - v.used);
  const expired = !!v.valid_until && v.valid_until < today(env);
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
    visibleFrom: v.visible_from,
    hidden: !!v.visible_from && v.visible_from > today(env), // nur für die schenkende Person relevant
    seen: !!v.seen_at,
    status,
    isNew,
    createdAt: v.created_at,
    // byIssuer: von der schenkenden Person als eingelöst markiert
    redemptions: redemptions.map((r) => ({ at: r.redeemed_at, byIssuer: r.by_user_id === v.from_user_id })),
  };
}

async function loadVoucher(env, id) {
  const v = await env.DB.prepare(`${VOUCHER_SELECT} WHERE v.id = ?`).bind(id).first();
  if (!v) return null;
  const { results } = await env.DB.prepare('SELECT redeemed_at, by_user_id FROM redemptions WHERE voucher_id = ? ORDER BY redeemed_at DESC')
    .bind(id).all();
  return { row: v, redemptions: results };
}

async function currentUser(request, env) {
  const token = getCookie(request, 'sid');
  if (!token) return null;
  const row = await env.DB.prepare(`
    SELECT u.id, u.username, u.display_name FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`).bind(token, Date.now()).first();
  return row ? publicUser(row) : null;
}

async function newCount(env, userId) {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM vouchers v WHERE v.to_user_id = ? AND v.seen_at IS NULL AND ${VISIBLE}`)
    .bind(userId, today(env)).first();
  return row.n;
}

/**
 * Prüft die Felder eines Gutscheins. Beim Bearbeiten (existing = bisherige Zeile) gelten
 * ein paar Zusatzregeln, z. B. darf man nicht weniger Einlösungen erlauben als schon passiert sind.
 */
function readVoucherFields(b, env, existing = null) {
  const title = clean(b.title);
  const description = clean(b.description);
  const finePrint = clean(b.finePrint);
  const emoji = clean(b.emoji) || '🎁';
  const color = COLORS.includes(b.color) ? b.color : 'peach';
  const usesTotal = Number(b.usesTotal ?? 1);
  const validUntil = clean(b.validUntil) || null;
  const visibleFrom = clean(b.visibleFrom) || null;
  const day = today(env);

  if (!title) throw new HttpError(400, 'Der Gutschein braucht einen Titel.');
  if (title.length > 80) throw new HttpError(400, 'Der Titel darf höchstens 80 Zeichen lang sein.');
  if (description.length > 600) throw new HttpError(400, 'Die Beschreibung darf höchstens 600 Zeichen lang sein.');
  if (finePrint.length > 200) throw new HttpError(400, 'Das Kleingedruckte darf höchstens 200 Zeichen lang sein.');
  if (emoji.length > 16) throw new HttpError(400, 'Bitte nur ein Emoji (oder zwei) verwenden.');
  if (!Number.isInteger(usesTotal) || usesTotal < 0 || usesTotal > 99) {
    throw new HttpError(400, 'Anzahl Einlösungen: 1 bis 99 (oder unbegrenzt).');
  }
  if (existing && usesTotal !== 0 && usesTotal < existing.used) {
    throw new HttpError(400, `Der Gutschein wurde schon ${existing.used}-mal eingelöst. Weniger geht nicht mehr.`);
  }

  // Ein unverändertes Datum darf beim Bearbeiten auch in der Vergangenheit liegen
  const changed = (newVal, oldKey) => !existing || newVal !== existing[oldKey];

  if (validUntil) {
    if (!isDate(validUntil)) throw new HttpError(400, 'Das Ablaufdatum ist ungültig.');
    if (validUntil < day && changed(validUntil, 'valid_until')) {
      throw new HttpError(400, 'Das Ablaufdatum liegt in der Vergangenheit. Das wäre schon etwas gemein. 😅');
    }
  }
  if (visibleFrom) {
    if (!isDate(visibleFrom)) throw new HttpError(400, 'Das Datum bei „Sichtbar ab“ ist ungültig.');
    if (changed(visibleFrom, 'visible_from')) {
      if (visibleFrom < day) throw new HttpError(400, '„Sichtbar ab“ liegt in der Vergangenheit.');
      if (existing && (existing.seen_at || existing.used > 0)) {
        throw new HttpError(400, `${existing.to_name} hat den Gutschein schon gesehen. Verstecken geht nicht mehr. 😄`);
      }
    }
    if (validUntil && validUntil < visibleFrom) {
      throw new HttpError(400, 'Der Gutschein würde ablaufen, bevor er sichtbar wird. Das wäre fies. 😄');
    }
  }
  return { title, description, finePrint, emoji, color, usesTotal, validUntil, visibleFrom };
}

function requireUser(user) {
  if (!user) throw new HttpError(401, 'Bitte zuerst einloggen.');
}

// --------------------------------------------------------------------------
// API-Routen
// --------------------------------------------------------------------------

async function handleApi(request, env, url) {
  await ensureSchema(env.DB);

  const method = request.method;
  const path = url.pathname;
  const user = await currentUser(request, env);
  const inviteCode = clean(env.INVITE_CODE);
  // REGISTRATION_OPEN = "false" in wrangler.jsonc → niemand kann sich mehr neu registrieren
  const registrationOpen = clean(env.REGISTRATION_OPEN).toLowerCase() !== 'false';

  // --- Auth ---------------------------------------------------------------

  if (path === '/api/me' && method === 'GET') {
    return json({
      user,
      newCount: user ? await newCount(env, user.id) : 0,
      inviteRequired: !!inviteCode,
      registrationOpen,
    });
  }

  if (path === '/api/register' && method === 'POST') {
    await checkRateLimit(request, env);
    const body = await readJson(request);
    const username = clean(body.username).toLowerCase();
    const displayName = clean(body.displayName) || username;
    const password = typeof body.password === 'string' ? body.password : '';

    if (!registrationOpen) throw new HttpError(403, 'Die Registrierung ist geschlossen.');
    if (inviteCode && clean(body.inviteCode) !== inviteCode) throw new HttpError(403, 'Der Einladungscode stimmt nicht.');
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      throw new HttpError(400, 'Benutzername: 3–30 Zeichen, nur Buchstaben, Zahlen, Punkt, Binde- oder Unterstrich.');
    }
    if (displayName.length > 40) throw new HttpError(400, 'Der Anzeigename darf höchstens 40 Zeichen lang sein.');
    if (password.length < 6 || password.length > 200) throw new HttpError(400, 'Das Passwort muss mindestens 6 Zeichen lang sein.');

    const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    if (exists) throw new HttpError(409, 'Diesen Benutzernamen gibt es schon.');

    const hash = await hashPassword(password);
    let userId;
    try {
      const res = await env.DB.prepare('INSERT INTO users (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .bind(username, displayName, hash, nowIso()).run();
      userId = res.meta.last_row_id;
    } catch {
      throw new HttpError(409, 'Diesen Benutzernamen gibt es schon.');
    }
    const cookie = await startSession(request, env, userId);
    return json({ user: { id: userId, username, displayName }, newCount: 0 }, 201, { 'Set-Cookie': cookie });
  }

  if (path === '/api/login' && method === 'POST') {
    await checkRateLimit(request, env);
    const body = await readJson(request);
    const username = clean(body.username).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const row = username ? await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first() : null;

    if (!row || !(await verifyPassword(password, row.password_hash))) {
      throw new HttpError(401, 'Benutzername oder Passwort stimmt nicht.');
    }
    const cookie = await startSession(request, env, row.id);
    return json({ user: publicUser(row), newCount: await newCount(env, row.id) }, 200, { 'Set-Cookie': cookie });
  }

  if (path === '/api/logout' && method === 'POST') {
    const token = getCookie(request, 'sid');
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(request, '', 0) });
  }

  // Ab hier nur noch für eingeloggte Leute
  requireUser(user);

  // --- Users --------------------------------------------------------------

  if (path === '/api/users' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, username, display_name FROM users WHERE id != ? ORDER BY display_name COLLATE NOCASE')
      .bind(user.id).all();
    return json({ users: results.map(publicUser) });
  }

  // --- Einstellungen ------------------------------------------------------

  if (path === '/api/account' && method === 'PATCH') {
    const body = await readJson(request);
    const displayName = clean(body.displayName);
    if (!displayName) throw new HttpError(400, 'Der Anzeigename darf nicht leer sein.');
    if (displayName.length > 40) throw new HttpError(400, 'Der Anzeigename darf höchstens 40 Zeichen lang sein.');
    await env.DB.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind(displayName, user.id).run();
    return json({ user: { ...user, displayName } });
  }

  if (path === '/api/account/password' && method === 'POST') {
    await checkRateLimit(request, env);
    const body = await readJson(request);
    const current = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const next = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (next.length < 6 || next.length > 200) throw new HttpError(400, 'Das neue Passwort muss mindestens 6 Zeichen lang sein.');

    const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
    if (!(await verifyPassword(current, row.password_hash))) throw new HttpError(400, 'Das aktuelle Passwort stimmt nicht.');

    // Neues Passwort speichern und alle anderen Geräte abmelden (dieses bleibt eingeloggt)
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(next), user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').bind(user.id, getCookie(request, 'sid')),
    ]);
    return json({ ok: true });
  }

  // --- Gutscheine ---------------------------------------------------------

  if (path === '/api/vouchers' && method === 'GET') {
    const sent = url.searchParams.get('box') === 'sent';
    const day = today(env);
    // Verschenkte: alle. Erhaltene: nur die, deren "Sichtbar ab"-Datum erreicht ist.
    const where = sent ? 'v.from_user_id = ?' : `v.to_user_id = ? AND ${VISIBLE}`;
    const params = sent ? [user.id] : [user.id, day];
    // Erhaltene nach dem Tag sortieren, an dem sie aufgetaucht sind (Überraschungen also oben)
    const order = sent ? 'v.created_at DESC' : 'COALESCE(v.visible_from, v.created_at) DESC, v.id DESC';
    const [vouchers, redemptions] = await env.DB.batch([
      env.DB.prepare(`${VOUCHER_SELECT} WHERE ${where} ORDER BY ${order}`).bind(...params),
      env.DB.prepare(`
        SELECT r.voucher_id, r.redeemed_at, r.by_user_id FROM redemptions r
        JOIN vouchers v ON v.id = r.voucher_id
        WHERE ${where} ORDER BY r.redeemed_at DESC`).bind(...params),
    ]);

    const byVoucher = new Map();
    for (const r of redemptions.results) {
      if (!byVoucher.has(r.voucher_id)) byVoucher.set(r.voucher_id, []);
      byVoucher.get(r.voucher_id).push(r);
    }
    const list = vouchers.results.map((v) =>
      serializeVoucher(v, env, byVoucher.get(v.id) || [], { isNew: !sent && !v.seen_at }));

    if (!sent) {
      // Nur sichtbare als gesehen markieren – Überraschungen bleiben "neu", bis sie auftauchen
      await env.DB.prepare(`UPDATE vouchers AS v SET seen_at = ? WHERE v.to_user_id = ? AND v.seen_at IS NULL AND ${VISIBLE}`)
        .bind(nowIso(), user.id, day).run();
    }
    return json({ vouchers: list });
  }

  if (path === '/api/vouchers' && method === 'POST') {
    const b = await readJson(request);
    const toUserId = Number(b.toUserId);
    const recipient = Number.isInteger(toUserId)
      ? await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(toUserId).first()
      : null;
    if (!recipient) throw new HttpError(400, 'Für wen ist der Gutschein? Bitte jemanden auswählen.');
    if (toUserId === user.id) throw new HttpError(400, 'Gutscheine an dich selbst? Netter Versuch. 😄');
    const { title, description, finePrint, emoji, color, usesTotal, validUntil, visibleFrom } = readVoucherFields(b, env);

    const res = await env.DB.prepare(`
      INSERT INTO vouchers (from_user_id, to_user_id, title, description, fine_print, emoji, color, uses_total, valid_until, visible_from, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(user.id, toUserId, title, description, finePrint, emoji, color, usesTotal, validUntil, visibleFrom, nowIso()).run();
    const v = await loadVoucher(env, res.meta.last_row_id);
    return json({ voucher: serializeVoucher(v.row, env, v.redemptions) }, 201);
  }

  const redeemMatch = path.match(/^\/api\/vouchers\/(\d+)\/redeem$/);
  if (redeemMatch && method === 'POST') {
    const id = Number(redeemMatch[1]);
    const v = await loadVoucher(env, id);
    const isRecipient = v && v.row.to_user_id === user.id;
    const isIssuer = v && v.row.from_user_id === user.id; // "als eingelöst markieren"
    // Noch versteckte Überraschungen gibt es für die beschenkte Person "noch nicht"
    const hidden = v && v.row.visible_from && v.row.visible_from > today(env);
    if (!v || (!isRecipient && !isIssuer) || (isRecipient && hidden)) {
      throw new HttpError(404, 'Diesen Gutschein gibt es nicht (mehr).');
    }
    if (isIssuer && hidden) {
      throw new HttpError(400, 'Der Gutschein ist noch versteckt. Einlösen geht erst, wenn er sichtbar ist.');
    }
    // Die schenkende Person darf auch abgelaufene als eingelöst markieren (z. B. knapp vorher passiert)
    if (isRecipient && v.row.valid_until && v.row.valid_until < today(env)) {
      throw new HttpError(400, 'Dieser Gutschein ist leider abgelaufen. 😢');
    }

    // In einem einzigen Statement prüfen und einfügen, damit Doppelklicks nicht zu viel einlösen
    const res = await env.DB.prepare(`
      INSERT INTO redemptions (voucher_id, redeemed_at, by_user_id)
      SELECT v.id, ?, ? FROM vouchers v
      WHERE v.id = ?
        AND (v.uses_total = 0 OR (SELECT COUNT(*) FROM redemptions r WHERE r.voucher_id = v.id) < v.uses_total)`)
      .bind(nowIso(), user.id, id).run();
    if (!res.meta.changes) throw new HttpError(400, 'Dieser Gutschein ist schon aufgebraucht.');

    const updated = await loadVoucher(env, id);
    return json({ voucher: serializeVoucher(updated.row, env, updated.redemptions) });
  }

  // Letzte Einlösung rückgängig machen (nur die schenkende Person)
  const undoMatch = path.match(/^\/api\/vouchers\/(\d+)\/redemptions\/last$/);
  if (undoMatch && method === 'DELETE') {
    const id = Number(undoMatch[1]);
    const v = await loadVoucher(env, id);
    if (!v || v.row.from_user_id !== user.id) throw new HttpError(404, 'Diesen Gutschein gibt es nicht (mehr).');
    if (!v.row.used) throw new HttpError(400, 'Da gibt es nichts rückgängig zu machen. Der Gutschein ist noch nicht eingelöst.');
    // Ein offenes Popup für diese Einlösung verschwindet damit automatisch mit
    await env.DB.prepare(`
      DELETE FROM redemptions
      WHERE id = (SELECT id FROM redemptions WHERE voucher_id = ? ORDER BY redeemed_at DESC, id DESC LIMIT 1)`)
      .bind(id).run();
    const updated = await loadVoucher(env, id);
    return json({ voucher: serializeVoucher(updated.row, env, updated.redemptions) });
  }

  const idMatch = path.match(/^\/api\/vouchers\/(\d+)$/);

  // Einzelner Gutschein (zum Bearbeiten, nur für die schenkende Person)
  if (idMatch && method === 'GET') {
    const v = await loadVoucher(env, Number(idMatch[1]));
    if (!v || v.row.from_user_id !== user.id) throw new HttpError(404, 'Diesen Gutschein gibt es nicht (mehr).');
    return json({ voucher: serializeVoucher(v.row, env, v.redemptions) });
  }

  if (idMatch && method === 'PUT') {
    const id = Number(idMatch[1]);
    const v = await loadVoucher(env, id);
    if (!v || v.row.from_user_id !== user.id) throw new HttpError(404, 'Diesen Gutschein gibt es nicht (mehr).');
    const f = readVoucherFields(await readJson(request), env, v.row);
    await env.DB.prepare(`
      UPDATE vouchers SET title = ?, description = ?, fine_print = ?, emoji = ?, color = ?,
                          uses_total = ?, valid_until = ?, visible_from = ?
      WHERE id = ?`)
      .bind(f.title, f.description, f.finePrint, f.emoji, f.color, f.usesTotal, f.validUntil, f.visibleFrom, id).run();
    const updated = await loadVoucher(env, id);
    return json({ voucher: serializeVoucher(updated.row, env, updated.redemptions) });
  }

  if (idMatch && method === 'DELETE') {
    const id = Number(idMatch[1]);
    const v = await loadVoucher(env, id);
    if (!v || v.row.from_user_id !== user.id) throw new HttpError(404, 'Diesen Gutschein gibt es nicht (mehr).');
    if (v.row.used > 0) throw new HttpError(400, 'Der wurde schon eingelöst. Zurückziehen gilt nicht mehr! 😏');
    await env.DB.prepare('DELETE FROM vouchers WHERE id = ? AND NOT EXISTS (SELECT 1 FROM redemptions WHERE voucher_id = ?)')
      .bind(id, id).run();
    return json({ ok: true });
  }

  // --- Benachrichtigungen: "X hat Y eingelöst" für die jeweils andere Person ---

  if (path === '/api/notifications' && method === 'GET') {
    const { results } = await env.DB.prepare(`
      SELECT r.id, r.redeemed_at, v.id AS voucher_id, v.title, v.emoji,
             (COALESCE(r.by_user_id, v.to_user_id) = v.from_user_id) AS by_issuer,
             u.display_name AS by_name
      FROM redemptions r
      JOIN vouchers v ON v.id = r.voucher_id
      JOIN users u ON u.id = COALESCE(r.by_user_id, v.to_user_id)
      WHERE r.acknowledged_at IS NULL
        AND (v.from_user_id = ? OR v.to_user_id = ?)
        AND COALESCE(r.by_user_id, v.to_user_id) != ?
      ORDER BY r.redeemed_at`).bind(user.id, user.id, user.id).all();
    return json({
      notifications: results.map((n) => ({
        id: n.id,
        at: n.redeemed_at,
        voucherId: n.voucher_id,
        title: n.title,
        emoji: n.emoji,
        byName: n.by_name,
        byIssuer: !!n.by_issuer,
      })),
    });
  }

  if (path === '/api/notifications/ack' && method === 'POST') {
    const body = await readJson(request);
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isInteger).slice(0, 200) : [];
    if (ids.length) {
      // Nur eigene Benachrichtigungen (Einlösungen der anderen Person) abhaken
      await env.DB.prepare(`
        UPDATE redemptions SET acknowledged_at = ?
        WHERE id IN (${ids.map(() => '?').join(',')})
          AND acknowledged_at IS NULL
          AND voucher_id IN (SELECT id FROM vouchers WHERE from_user_id = ? OR to_user_id = ?)
          AND COALESCE(by_user_id, (SELECT to_user_id FROM vouchers WHERE id = voucher_id)) != ?`)
        .bind(nowIso(), ...ids, user.id, user.id, user.id).run();
    }
    return json({ ok: true });
  }

  throw new HttpError(404, 'Nicht gefunden.');
}

// --------------------------------------------------------------------------
// Einstiegspunkt
// --------------------------------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    try {
      return await handleApi(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Da ist auf dem Server etwas schiefgelaufen.' }, 500);
    }
  },
};
