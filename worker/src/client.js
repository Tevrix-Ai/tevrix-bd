/*
 * Runs in the browser, before Dashboard.html's own script. Dashboard.html talks to its server through
 * google.script.run; this gives it one that works on Cloudflare:
 *
 *   reading   fetch the tabs from the Worker (/api/data) and run Web.gs here, in the page
 *   writing   send the action to the Worker (/api/call), which runs Web.gs there and saves to the Sheet.
 *             While the Worker is read-only it refuses, and the page says so.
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
  var lastTabs = null; // the tabs of the last full load, to tell the Worker which row an action is about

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
      if (!query.only) { saveHints(__assemble.hintsFrom(made.tabs)); lastTabs = made.tabs; setBar(data.meta.readOnly); }
      return out;
    });
  }

  /** The Sheet row a lead sat on at the last load. Only a time saver: the Worker checks it and looks again if it is wrong. */
  function rowHint(id) {
    var hint = {};
    if (!lastTabs || (typeof id !== 'string' && typeof id !== 'number')) return hint;
    ['Outreach', 'Leads'].forEach(function (tab) {
      var t = lastTabs[tab];
      if (!t) return;
      var c = t.header.map(function (h) { return String(h).trim(); }).indexOf('lead_id');
      if (c === -1) return;
      for (var i = 0; i < t.rows.length; i++) {
        var r = t.rows[i];
        if (r && r[c] !== undefined && String(r[c]) === String(id)) { hint[tab] = t.firstRow + i; return; }
      }
    });
    return hint;
  }

  function write(name, args) {
    return fetch('/api/call', {
      method: 'POST', credentials: 'same-origin', redirect: 'manual', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-console': '1' },
      body: JSON.stringify({ fn: name, args: args, hint: rowHint(args[0]) })
    }).then(function (res) {
      if (res.type === 'opaqueredirect' || res.status === 0) throw new Error('Your sign-in has expired. Reload the page to sign in again.');
      return res.json().then(function (body) {
        if (!res.ok) throw new Error((body && body.error) || ('That did not save (' + res.status + ').'));
        return body.result;
      }, function () { throw new Error('That did not save (' + res.status + '). Reload and check before trying again.'); });
    });
  }

  function run(name, args) {
    if (/_$/.test(name) || typeof web[name] !== 'function') return Promise.reject(new Error('Script function not found: ' + name));
    if (!READS[name]) return write(name, args);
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

  // The bar across the top, for as long as this console is in testing next to the Apps Script one.
  var barState = null;
  function setBar(readOnly) {
    barState = readOnly;
    var bar = document.getElementById('previewBar');
    if (!bar) return;
    bar.innerHTML = readOnly === true
      ? '<span>NEW CONSOLE · READ-ONLY</span><span>·</span><span>Live data from the Sheet. Buttons do nothing here yet: make changes in the main console.</span>'
      : readOnly === false
        ? '<span>NEW CONSOLE · IN TESTING</span><span>·</span><span>Live data. Changes you make here are saved to the Sheet.</span>'
        : '<span>NEW CONSOLE · IN TESTING</span>';
    bar.hidden = false;
    document.body.classList.add('has-bar');
  }
  document.addEventListener('DOMContentLoaded', function () { setBar(barState); });
})();
