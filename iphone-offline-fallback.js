// Serve a locked notice on an offline navigation. No workout or token is cached.
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const preview = new URL("private-workout-preview.html", self.registration.scope);
  const request = new URL(event.request.url);
  if (event.request.mode !== "navigate" || request.origin !== preview.origin ||
      request.pathname !== preview.pathname) return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Private workout locked</title><h1>Private workout locked</h1>' +
    '<p>Refreshing or closing the tab ends offline access. Reconnect, reload, and unlock to check the last committed revision. ' +
    'Any save that had not committed may be missing.</p>',
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" } }
  )));
});
