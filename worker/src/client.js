/*
 * Runs in the browser, before Dashboard.html's own script. Dashboard.html talks to its server through
 * google.script.run; this gives it one that works on Cloudflare:
 *
 *   reading   fetch the tabs from the Worker (/api/data) and run Web.gs here, in the page
 *   writing   refused for now (step 2 is read-only)
 *
 * __gasLib, __assemble and __makeWeb come from src/gas.js, src/assemble.js and Web.gs, put on the page
 * by build.mjs.
 */
(function () {
  'use strict';
  var READS = { uiGetState: 1, uiGetStateJson: 1, uiGetRow: 1 };
  var HINTS_KEY = 'hm-read-hints';
  var gas = __gasLib.createGas();
  var web = __makeWeb(gas.globals, {});

  function savedHints() { try { return JSON.parse(localStorage.getItem(HINTS_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function saveHints(h) { try { localStorage.setItem(HINTS_KEY, JSON.stringify(h)); } catch (e) {} }

  function fetchData(query) {
    var qs = Object.keys(query).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(query[k]); }).join('&');
    return fetch('/api/data' + (qs ? '?' + qs : ''), { credentials: 'same-origin', redirect: 'manual', cache: 'no-store' }).then(function (res) {
      // Cloudflare Access answers an expired sign-in with a redirect to its login page.
      if (res.type === 'opaqueredirect' || res.status === 0) throw new Error('Your sign-in has expired. Reload the page to sign in again.');
      var meta = res.headers.get('x-console-meta');
      return res.json().then(function (body) {
        if (!res.ok) throw new Error((body && body.error) || ('The console could not load (' + res.status + ').'));
        return { meta: JSON.parse(decodeURIComponent(meta)), body: body };
      }, function () { throw new Error(res.ok ? 'The console got an answer it could not read. Reload to try again.' : 'The console could not load (' + res.status + ').'); });
    });
  }

  function contextOf(data) {
    var tabs = __assemble.tabsFromData(data.meta, data.body);
    // The Worker has already checked this person against DASHBOARD_USERS; Web.gs checks again from the same list.
    return { tabs: tabs, ctx: __gasLib.makeContext({ tabs: tabs, user: data.meta.user, editors: [data.meta.user], url: data.meta.sheetUrl }) };
  }

  /** Runs one read. With hints first; if they no longer fit the Sheet, once more with whole tabs. */
  function read(name, args, query, hinted) {
    var q = {}, k;
    for (k in query) q[k] = query[k];
    if (hinted) { var h = savedHints(); for (k in h) q[k] = h[k]; }
    return fetchData(q).then(function (data) {
      var made, out;
      try {
        made = contextOf(data);
        out = gas.run(made.ctx, function () { return web[name].apply(null, args); });
      } catch (e) {
        if (hinted && (e instanceof __assemble.StaleHints || __assemble.isNotRead(e))) { saveHints({}); return read(name, args, query, false); }
        throw e;
      }
      if (!query.only) saveHints(__assemble.hintsFrom(made.tabs));
      return out;
    });
  }

  function run(name, args) {
    if (/_$/.test(name) || typeof web[name] !== 'function') return Promise.reject(new Error('Script function not found: ' + name));
    if (!READS[name]) return Promise.reject(new Error('This test console is read-only. Make changes in the main console for now.'));
    return read(name, args, name === 'uiGetRow' ? { only: 'outreach' } : {}, name !== 'uiGetRow');
  }

  function runner(ok, fail) {
    return new Proxy({}, {
      get: function (_, name) {
        if (name === 'withSuccessHandler') return function (h) { return runner(h, fail); };
        if (name === 'withFailureHandler') return function (h) { return runner(ok, h); };
        return function () {
          var args = JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments)));
          run(String(name), args).then(function (r) { if (ok) ok(r === undefined ? null : JSON.parse(JSON.stringify(r))); },
            function (e) { if (fail) fail(e); else console.error(e); });
        };
      }
    });
  }
  // No google.script.url or .history: Dashboard.html then keeps its place in the address bar itself (#review and so on).
  window.google = { script: { run: runner(null, null) } };

  document.addEventListener('DOMContentLoaded', function () {
    var bar = document.getElementById('previewBar');
    if (!bar) return;
    bar.innerHTML = '<span>READ-ONLY TEST</span><span>·</span><span>Live data from the Sheet. Buttons do nothing here yet: make changes in the main console.</span>';
    bar.hidden = false;
    document.body.classList.add('has-bar');
  });
})();
