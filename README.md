# 🎟️ Gutschein-Heftli

Kleine Webseite, um sich gegenseitig (herrlich unnötige) Gutscheine auszustellen, zu verschenken und einzulösen.

- Konten mit Benutzername und Passwort
- Gutscheine mit Titel, Beschreibung, Kleingedrucktem, Emoji und Farbe
- Einlösbar 1–99 Mal oder unbegrenzt, optional mit Ablaufdatum
- Die beschenkte Person löst ein, die schenkende Person sieht wann
- Zurückziehen geht nur, solange noch nichts eingelöst wurde
- Wer einen Gutschein ausgestellt hat, kann ihn bearbeiten und selbst als eingelöst markieren
- Popup beim nächsten Öffnen, wenn die andere Person etwas eingelöst hat
- Überraschungen: Gutscheine erst ab einem bestimmten Datum sichtbar (z. B. Geburtstag)
- Einstellungen: Anzeigename und Passwort ändern

Läuft als **Cloudflare Worker** mit **D1**-Datenbank (SQLite bei Cloudflare).

## Lokal testen

```bash
npm install
npm run dev
```

Danach läuft die Seite auf <http://localhost:8787>. Die Datenbank ist dabei eine lokale Kopie im Ordner `.wrangler/`.
Die echten Daten online sind davon nicht betroffen.

> VS Code „Live Server“ reicht **nicht**: Der zeigt nur die Dateien an, das Backend läuft dann nicht.

## Online (Cloudflare)

Adresse: **https://gutscheine.leonwaser.ch**

Der Worker ist mit dem GitHub-Repo verbunden: Jeder Push auf `main` wird automatisch deployt.

- Der `name` in `wrangler.jsonc` muss gleich heissen wie der Worker im Cloudflare-Dashboard.
- Die D1-Datenbank `gutscheine-db` legt Wrangler beim ersten Deploy automatisch an. Die Tabellen erstellt der Worker beim ersten Aufruf selbst.
- Manuell deployen geht auch: `npm run deploy`.

### Einstellungen

Im Dashboard unter *Workers & Pages → Worker → Settings → Variables and Secrets*:

| Name          | Art      | Wofür                                                                     |
|---------------|----------|---------------------------------------------------------------------------|
| `INVITE_CODE` | Secret   | Wenn gesetzt, braucht man diesen Code zum Registrieren (**empfohlen**)    |
| `TIMEZONE`    | Variable | Zeitzone für Ablaufdaten, Standard `Europe/Zurich` (in `wrangler.jsonc`)  |
| `REGISTRATION_OPEN` | Variable | `"false"` = Registrierung geschlossen (in `wrangler.jsonc`). Für ein neues Konto auf `"true"` setzen, pushen, danach wieder schliessen. |

Lokal kann man `INVITE_CODE` in einer Datei `.dev.vars` setzen (`INVITE_CODE=abc`). Diese Datei wird nicht committet.

## Passwort vergessen

Wer sein Passwort vergessen hat, kann es nicht selbst zurücksetzen (es gibt keine E-Mail-Adressen).
Die Person, die die Seite betreibt, setzt es so neu:

```bash
npm run reset-password -- <benutzername> <neues-passwort>          # online
npm run reset-password -- <benutzername> <neues-passwort> --local  # lokale Test-Datenbank
```

Dafür braucht es ein `npx wrangler login` mit Zugriff auf das Cloudflare-Konto.

## Aufbau

```
src/worker.js    Backend (Cloudflare Worker): Login, Sessions, Gutschein-API, D1
wrangler.jsonc   Cloudflare-Konfiguration
scripts/
  reset-password.mjs  Passwort eines Kontos zurücksetzen
public/
  index.html     Grundgerüst
  style.css      Aussehen
  app.js         Frontend (ohne Framework)
  fonts/         Schrift Nunito (SIL Open Font License)
  _headers       Sicherheits-Header für die statischen Dateien
```
