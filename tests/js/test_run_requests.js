// The Run buttons of the console on Cloudflare: runRequestTick in Code.gs. Run: node tests/js/test_run_requests.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../apps-script/Code.gs'), 'utf8');
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }

const HEAD = ['time', 'mailbox', 'action', 'lead_id', 'detail'];
const minsAgo = (m) => new Date(Date.now() - m * 60000);

/** Code.gs with a Log tab, script properties and the four steps replaced by counters. */
function load(rows, props) {
  const log = [HEAD].concat(rows || []), store = Object.assign({}, props || {}), ran = [], reads = [];
  const sheet = {
    getLastRow: () => log.length, getLastColumn: () => HEAD.length,
    getRange: (r, c, nr, nc) => ({ getValues: () => { reads.push([r, nr]); return log.slice(r - 1, r - 1 + nr).map((x) => x.slice(0, nc)); } })
  };
  const ctx = {
    console,
    SpreadsheetApp: { getActive: () => ({ getSheetByName: (n) => (n === 'Log' ? sheet : null) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in store ? store[k] : null), setProperty: (k, v) => { store[k] = v; } }) }
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  ctx.log_ = (action, id, detail) => log.push([new Date(), 'bd@tevrix.example', action, id || '', detail || '']);
  const step = (name, fn) => { ctx[name] = () => { ran.push(name); return fn ? fn() : undefined; }; };
  step('sendNow', () => { ctx.log_('sent_first', 'L-1', 'Acme'); });
  step('checkNow'); step('dispatchIntake'); step('sendTestEmail', () => ({ message: 'Test email sent to you@tevrix.example.' }));
  return { ctx, log, store, ran, reads, step, after: (n) => log.slice(n).map((r) => r.slice(2)) };
}
const request = (step, id, age, who) => [minsAgo(age || 0), who || 'founder@tevrix.example', 'run_request', id, step];

{
  const t = load([[minsAgo(5), 'bd@tevrix.example', 'sent_first', 'L-9', 'Old'], request('send', 'R-old', 1)]);
  t.ctx.runRequestTick();
  check(t.ran.length === 0 && t.store.RUN_REQUEST_ROW === '3', 'first ever run: nothing asked for earlier is run, the place is remembered');
  t.ctx.runRequestTick();
  check(t.ran.length === 0 && t.reads.length === 0, 'no new Log rows: nothing is read');
}
{
  const t = load([], { RUN_REQUEST_ROW: '1' });
  t.log.push(request('send', 'R-1'));
  t.ctx.runRequestTick();
  check(t.ran.join() === 'sendNow', 'a request runs its step');
  const out = t.after(2);
  check(out.length === 2 && out[1][0] === 'run_done' && out[1][1] === 'R-1', 'run_done is logged with the request id');
  check(out[1][2] === 'Send due emails: done.', 'with no Web.gs summary the message is the plain one: ' + out[1][2]);
  check(t.store.RUN_REQUEST_ROW === '2', 'the place moved past the request before it ran');
  t.ctx.runRequestTick();
  check(t.ran.length === 1, 'the next minute does not run it again');
  check(t.store.RUN_REQUEST_ROW === '4', 'and moves past the rows the run itself wrote');
}
{
  const t = load([], { RUN_REQUEST_ROW: '1' });
  t.ctx.uiRunSummary_ = (key, sh, start) => 'Sent 1 first email. (' + key + ', rows after ' + start + ')';
  t.log.push(request('send', 'R-2'));
  t.ctx.runRequestTick();
  check(t.after(2)[1][2] === 'Sent 1 first email. (send, rows after 2)', 'Web.gs writes the message from the rows the run added');
}
{
  const t = load([], { RUN_REQUEST_ROW: '1' });
  t.log.push(request('test', 'R-3'));
  t.ctx.runRequestTick();
  check(t.after(2)[0][2] === 'Test email sent to you@tevrix.example.', 'a step that returns its own message is quoted');
}
{
  const t = load([], { RUN_REQUEST_ROW: '1' });
  t.log.push(request('send', 'R-a'), request('replies', 'R-b'), request('send', 'R-c'), request('intake', 'R-d'));
  t.ctx.runRequestTick();
  check(t.ran.join() === 'sendNow,checkNow,dispatchIntake', 'several requests in one minute: each step once, in order (' + t.ran.join() + ')');
  const done = t.after(5).filter((r) => r[0] === 'run_done').map((r) => r[1]);
  check(done.join() === 'R-a,R-b,R-c,R-d', 'every request gets its answer: ' + done.join());
}
{
  const t = load([], { RUN_REQUEST_ROW: '1' });
  t.log.push(request('send', 'R-late', 45), request('send', 'R-odd', -30), [ 'yesterday', 'x', 'run_request', 'R-text', 'send' ]);
  t.ctx.runRequestTick();
  check(t.ran.length === 0, 'a request older than 10 minutes, from the future, or with no time is not run');
  check(t.after(4).every((r) => r[0] === 'run_skipped') && t.after(4).length === 3, 'each is answered with run_skipped');
}
{
  const t = load([], { RUN_REQUEST_ROW: '1' });
  t.log.push(request('deleteEverything', 'R-x'), request('constructor', 'R-y'), request('toString', 'R-z'), request('', 'R-0'));
  t.ctx.runRequestTick();
  check(t.ran.length === 0 && t.after(5).every((r) => r[0] === 'run_error'), 'only the four known steps can be asked for');
}
{
  const t = load([], { RUN_REQUEST_ROW: '1' });
  t.step('sendNow', () => { throw new Error('Gmail said no'); });
  t.log.push(request('send', 'R-f'), request('replies', 'R-g'));
  t.ctx.runRequestTick();
  const out = t.after(3);
  check(out[0][0] === 'run_error' && /Send due emails failed: Gmail said no/.test(out[0][2]), 'a step that throws is logged as run_error');
  check(t.ran.join() === 'sendNow,checkNow' && out[1][0] === 'run_done', 'and the next request still runs');
}
{
  const t = load([request('send', 'R-1')], { RUN_REQUEST_ROW: '40' });
  t.ctx.runRequestTick();
  check(t.ran.length === 0 && t.store.RUN_REQUEST_ROW === '2', 'the Log got shorter than the remembered place: start again from its end');
}
{
  const t = load();
  check(t.ctx.HANDLERS.indexOf('runRequestTick') !== -1, 'Install triggers replaces the timer like the others');
  check(/newTrigger\('runRequestTick'\)\.timeBased\(\)\.everyMinutes\(1\)/.test(src), 'and creates it on a one-minute timer');
  const web = fs.readFileSync(path.join(__dirname, '../../apps-script/Web.gs'), 'utf8');
  const uiRun = vm.runInNewContext(web.slice(web.indexOf('var UI_RUN = {'), web.indexOf('};', web.indexOf('var UI_RUN = {')) + 2) + '; UI_RUN');
  check(JSON.stringify(uiRun) === JSON.stringify(t.ctx.RUN_STEPS), 'the steps are the same as the Run buttons in Web.gs');
}

console.log(fails ? fails + ' check(s) failed' : 'all run request checks passed');
process.exit(fails ? 1 : 0);
