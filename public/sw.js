// Service Worker für die App-Installation.
// Bewusst ohne Cache: Die Seite kommt immer frisch vom Server, damit nach einem
// Update nie eine alte Version hängen bleibt. Nur ohne Internet gibt es eine kurze Meldung.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const OFFLINE_PAGE = `<!DOCTYPE html>
<html lang="de-CH"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gutschein-Heftli</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box;
         font-family: system-ui, sans-serif; background: #f6efe3; color: #2a2630; text-align: center; }
  .card { background: #fffdf8; border: 2px solid #2a2630; border-radius: 14px; box-shadow: 4px 4px 0 #2a2630; padding: 28px; max-width: 340px; }
  h1 { font-size: 1.3rem; margin: 8px 0; } p { color: #6f6878; margin: 0 0 18px; }
  button { font: inherit; font-weight: 800; padding: 10px 18px; background: #ff7a59; border: 2px solid #2a2630;
           border-radius: 12px; box-shadow: 3px 3px 0 #2a2630; cursor: pointer; }
</style></head>
<body><div class="card"><div style="font-size:3rem">📡</div><h1>Keine Verbindung</h1>
<p>Für deine Gutscheine braucht es Internet. Versuch es gleich nochmal.</p>
<button onclick="location.reload()">Nochmal versuchen</button></div></body></html>`;

self.addEventListener('fetch', (event) => {
  // Nur Seitenaufrufe abfangen; alles andere (API, Bilder, …) geht normal ans Netz
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    // cache: 'no-store' → nie eine alte Version aus dem Browser-Cache, offline also sicher die Meldung
    fetch(event.request.url, { cache: 'no-store', credentials: 'same-origin' })
      .catch(() => new Response(OFFLINE_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })),
  );
});
