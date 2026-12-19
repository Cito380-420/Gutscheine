# Passwort zurücksetzen

Wenn jemand sein Passwort vergessen hat:

1. Terminal im Projektordner öffnen.
2. Einmalig bei Cloudflare anmelden (falls noch nicht gemacht):
   ```bash
   npx wrangler login
   ```
3. Passwort neu setzen:
   ```bash
   npm run reset-password -- <benutzername> <neues-passwort>
   ```
   Beispiel:
   ```bash
   npm run reset-password -- max NeuesPasswort123
   ```
4. Bei Erfolg erscheint `✔ Passwort für "max" wurde zurückgesetzt.`
   Danach kann man sich mit dem neuen Passwort einloggen.

**Hinweise**

- Der Benutzername ist der Login-Name, nicht der Anzeigename.
- Das Passwort braucht mindestens 6 Zeichen.
- Das neue Passwort danach am besten selbst unter ⚙️ **Einstellungen** ändern.
- Mit `--local` am Ende wird nur die lokale Test-Datenbank geändert.
- Passwörter werden nur verschlüsselt (gehasht) gespeichert, nie im Klartext.
