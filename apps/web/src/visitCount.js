/*
 * Counts a visit to production with Cloudflare Web Analytics. vite.config.ts
 * writes this file into the document's head as an inline script, so the entry
 * bundle pays nothing for it.
 *
 * Only cockpit.conselit.be reports: staging, local development and the tests
 * add nothing. The script is added once the window's load event has fired, so a
 * slow or blocked one never delays the page or the service worker's
 * registration, and as a plain script: the update check takes the first
 * `script[type="module"][src]` on the page for the running build
 * (src/updating.ts), and this must never be that one. Cloudflare's own
 * script follows moves between pages inside the app. It is plain ES5 and takes
 * the window as its argument so a test can hand it a fake one
 * (tests/unit/visitCount.test.ts).
 */
(function (win) {
  if (win.location.hostname !== 'cockpit.conselit.be') return;
  win.addEventListener('load', function () {
    var doc = win.document;
    var script = doc.createElement('script');
    script.defer = true;
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    script.setAttribute('data-cf-beacon', '{"token": "f47757a2f1b14ed184e75f2c45ee3f2c"}');
    doc.head.appendChild(script);
  });
})(window);
