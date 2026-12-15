# console-link

A small branded page on Vercel (project hireminds-bd-console): console.tevrixai.com shows the Tevrix AI logo for a
moment, then opens the Tevrix BD Console (the Apps Script web app). The console itself still asks for a
tevrixai.com Google sign-in. Link previews (WhatsApp, Slack) and the browser tab use logo.jpg.

If the web app URL ever changes (a brand-new deployment rather than "Manage deployments → New version"),
update the URL in index.html (three places).

`new/index.html` is the same page for the console on Cloudflare (see `worker/README.md`), at
console.tevrixai.com/new while that console is in testing. If the Worker's address changes, update it there
(two places). At the switch-over the main page takes that address and `new/` can go.
