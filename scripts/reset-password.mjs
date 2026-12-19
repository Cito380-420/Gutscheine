// Passwort eines Kontos zurücksetzen (für vergessene Passwörter).
//
//   npm run reset-password -- <benutzername> <neues-passwort>           → online (Cloudflare D1)
//   npm run reset-password -- <benutzername> <neues-passwort> --local   → lokale Test-Datenbank
//
// Braucht ein "npx wrangler login" mit Zugriff auf das Cloudflare-Konto.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ITERATIONS = 60000; // gleich wie in src/worker.js (die Zahl wird im Hash mitgespeichert)
const DB_NAME = 'gutscheine-db';

const args = process.argv.slice(2);
const local = args.includes('--local');
const [username, password] = args.filter((a) => a !== '--local');

if (!username || !password) {
  console.error('Aufruf: npm run reset-password -- <benutzername> <neues-passwort> [--local]');
  process.exit(1);
}
const user = username.trim().toLowerCase();
if (!/^[a-z0-9._-]{3,30}$/.test(user)) {
  console.error('Ungültiger Benutzername.');
  process.exit(1);
}
if (password.length < 6 || password.length > 200) {
  console.error('Das Passwort muss mindestens 6 Zeichen lang sein.');
  process.exit(1);
}

// Gleiches Verfahren wie im Worker: PBKDF2-SHA256
const toHex = (buf) => Buffer.from(buf).toString('hex');
const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
const hash = `pbkdf2$${ITERATIONS}$${toHex(salt)}$${toHex(bits)}`;

// Benutzername ist oben auf [a-z0-9._-] geprüft, Hash besteht nur aus Hex-Zeichen → sicher im SQL
const sql = `UPDATE users SET password_hash = '${hash}' WHERE username = '${user}' RETURNING id`;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wrangler = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const result = spawnSync(
  process.execPath,
  [wrangler, 'd1', 'execute', DB_NAME, local ? '--local' : '--remote', '--json', '--command', sql],
  { cwd: root, encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } },
);

// RETURNING liefert die geänderte Zeile zurück – leer heisst: Konto gibt es nicht
let rows = null;
try {
  rows = JSON.parse(result.stdout)[0].results;
} catch {
  console.error('Fehler beim Ausführen von wrangler:\n' + (result.stderr || result.stdout));
  process.exit(1);
}

if (!rows.length) {
  console.error(`Kein Konto mit dem Benutzernamen "${user}" gefunden.`);
  process.exit(1);
}
console.log(`✔ Passwort für "${user}" ${local ? '(lokal) ' : ''}wurde zurückgesetzt.`);
