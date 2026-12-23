// The deploy sign-in helper, against a stand-in for Google. Run: node tests/js/test_deploy_login.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const tool = path.join(__dirname, '../../tools/deploy_login.js');
const lib = require(tool);
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }

const CLOUD = 'https://www.googleapis.com/auth/cloud-platform';
const NARROW = lib.SCOPES.join(' ');

/** A stand-in for Google's token address. `answer(form)` returns [status, body]. */
function fakeGoogle(answer) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const form = Object.fromEntries(new URLSearchParams(raw));
      seen.push(form);
      const [status, body] = answer(form);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () =>
    resolve({ url: 'http://127.0.0.1:' + server.address().port + '/token', seen, close: () => server.close() })));
}

/** Runs the helper. `onLink(link)` plays the browser once the helper prints its sign-in link. */
function runTool(args, env, onLink) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [tool].concat(args), { env: Object.assign({}, process.env, { DEPLOY_LOGIN_NO_BROWSER: '1' }, env) });
    let out = '', called = false;
    const grab = (c) => {
      out += c;
      const m = out.match(/https:\/\/accounts\.google\.com\S+/);
      if (m && onLink && !called) { called = true; onLink(m[0]); }
    };
    p.stdout.on('data', grab);
    p.stderr.on('data', grab);
    p.on('close', (code) => resolve({ code, out }));
  });
}
const tmpFile = (name) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-login-')), name);
const tokens = (scope) => ({ access_token: 'ACCESS-SECRET', refresh_token: 'REFRESH-SECRET', scope, token_type: 'Bearer', expires_in: 3599 });
/** What the browser does after "Allow": Google sends it back to the helper with a code. */
const allow = (code, changeState) => (link) => {
  const q = new URL(link).searchParams;
  const state = changeState ? 'someone-else' : q.get('state');
  http.get(q.get('redirect_uri').replace('localhost', '127.0.0.1') + '/?code=' + code + '&state=' + state, (r) => r.resume()).on('error', () => {});
};

(async () => {
  // ---- what it asks Google for
  const q = new URL(lib.authUrl('http://localhost:5555', 'abc')).searchParams;
  check(q.get('scope') === NARROW && lib.SCOPES.length === 2, 'asks for the two Apps Script permissions and nothing else');
  check(!/cloud-platform|drive|gmail|mail\.google/.test(q.get('scope')), 'does not ask for Google Cloud, Drive or Gmail');
  check(q.get('access_type') === 'offline' && q.get('prompt') === 'consent' && q.get('response_type') === 'code', 'asks for a lasting sign-in');
  check(!q.has('include_granted_scopes'), 'does not pull in permissions granted earlier');
  check(q.get('client_id') === lib.CLIENT_ID && q.get('redirect_uri') === 'http://localhost:5555' && q.get('state') === 'abc', 'uses clasp\'s app and this computer as the return address');

  // ---- the file clasp reads
  const f = lib.claspFile(tokens(NARROW), 1000);
  check(f.isLocalCreds === false && f.oauth2ClientSettings.clientId === lib.CLIENT_ID && f.oauth2ClientSettings.redirectUri === 'http://localhost',
    'file: clasp\'s "global" sign-in shape');
  check(f.token.refresh_token === 'REFRESH-SECRET' && f.token.access_token === 'ACCESS-SECRET' && f.token.scope === NARROW &&
    f.token.token_type === 'Bearer' && f.token.expiry_date === 1000 + 3599000, 'file: token fields and expiry time');

  // ---- signing in
  {
    const g = await fakeGoogle(() => [200, tokens(NARROW)]);
    const file = tmpFile('.clasprc.json');
    const r = await runTool([], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: file }, allow('CODE-1'));
    g.close();
    const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    check(r.code === 0 && saved && saved.token.refresh_token === 'REFRESH-SECRET' && saved.isLocalCreds === false, 'sign-in: writes the file');
    check(g.seen.length === 1 && g.seen[0].code === 'CODE-1' && g.seen[0].grant_type === 'authorization_code' &&
      /^http:\/\/localhost:\d+$/.test(g.seen[0].redirect_uri) && g.seen[0].client_id === lib.CLIENT_ID, 'sign-in: swaps the code for a sign-in');
    check(!/REFRESH-SECRET|ACCESS-SECRET/.test(r.out), 'sign-in: prints no token');
    check(/gh secret set CLASPRC_JSON/.test(r.out) && /Delete the file/.test(r.out), 'sign-in: says what to do next');
  }
  {
    const g = await fakeGoogle(() => [200, tokens(NARROW + ' ' + CLOUD)]);
    const file = tmpFile('.clasprc.json');
    const r = await runTool([], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: file }, allow('CODE-2'));
    g.close();
    check(r.code === 1 && !fs.existsSync(file) && /Google Cloud access/.test(r.out), 'sign-in: refuses to save one that came back with Google Cloud access');
  }
  {
    const g = await fakeGoogle(() => [200, tokens(lib.SCOPES[0])]);
    const file = tmpFile('.clasprc.json');
    const r = await runTool([], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: file }, allow('CODE-3'));
    g.close();
    check(r.code === 1 && !fs.existsSync(file) && /script\.deployments/.test(r.out), 'sign-in: refuses when a permission was not allowed');
  }
  {
    const g = await fakeGoogle(() => [200, Object.assign(tokens(NARROW), { refresh_token: undefined })]);
    const file = tmpFile('.clasprc.json');
    const r = await runTool([], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: file }, allow('CODE-4'));
    g.close();
    check(r.code === 1 && !fs.existsSync(file), 'sign-in: refuses an answer with no lasting sign-in');
  }
  {
    const g = await fakeGoogle(() => [200, tokens(NARROW)]);
    const file = tmpFile('.clasprc.json');
    const r = await runTool([], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: file }, allow('CODE-5', true));
    g.close();
    check(r.code === 1 && !fs.existsSync(file) && g.seen.length === 0, 'sign-in: ignores an answer meant for a different sign-in');
  }
  {
    const g = await fakeGoogle(() => [400, { error: 'invalid_grant', error_description: 'Bad Request' }]);
    const file = tmpFile('.clasprc.json');
    const r = await runTool([], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: file }, allow('CODE-6'));
    g.close();
    check(r.code === 1 && !fs.existsSync(file) && /invalid_grant/.test(r.out), 'sign-in: reports when Google refuses the code');
  }

  // ---- the check the deploy workflow runs
  const savedFile = (scope) => {
    const file = tmpFile('.clasprc.json');
    fs.writeFileSync(file, JSON.stringify(lib.claspFile(tokens(scope), Date.now())));
    return file;
  };
  {
    const g = await fakeGoogle(() => [200, { access_token: 'NEW-ACCESS-SECRET', expires_in: 3599, scope: NARROW, token_type: 'Bearer' }]);
    const file = savedFile(NARROW), before = fs.readFileSync(file, 'utf8');
    const r = await runTool(['--check'], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: file });
    g.close();
    check(r.code === 0 && /accepted/.test(r.out) && /script\.projects, script\.deployments/.test(r.out), 'check: passes and names the access');
    check(g.seen.length === 1 && g.seen[0].grant_type === 'refresh_token' && g.seen[0].refresh_token === 'REFRESH-SECRET', 'check: asks Google with the saved sign-in');
    check(!/SECRET/.test(r.out) && !/::warning::/.test(r.out), 'check: prints no token and no warning for a narrow sign-in');
    check(fs.readFileSync(file, 'utf8') === before, 'check: leaves the file as it was');
  }
  {
    const g = await fakeGoogle(() => [200, { access_token: 'X', expires_in: 3599, scope: NARROW + ' ' + CLOUD, token_type: 'Bearer' }]);
    const r = await runTool(['--check'], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: savedFile(NARROW + ' ' + CLOUD) });
    g.close();
    check(r.code === 0 && /::warning::.*Google Cloud access/.test(r.out), 'check: warns when the sign-in still has Google Cloud access');
  }
  {
    const g = await fakeGoogle(() => [400, { error: 'invalid_grant', error_description: 'reauth related error (invalid_rapt)', error_subtype: 'invalid_rapt' }]);
    const r = await runTool(['--check'], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: savedFile(NARROW + ' ' + CLOUD) });
    g.close();
    check(r.code === 1 && /::error::.*invalid_grant \/ invalid_rapt/.test(r.out) && /session rule/.test(r.out), 'check: fails and names the session rule');
    check(!/SECRET/.test(r.out), 'check: a refusal prints no token');
  }
  {
    const g = await fakeGoogle(() => [400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }]);
    const r = await runTool(['--check'], { DEPLOY_LOGIN_TOKEN_URL: g.url, DEPLOY_LOGIN_FILE: savedFile(NARROW) });
    g.close();
    check(r.code === 1 && /::error::.*invalid_grant\./.test(r.out) && /removed, replaced/.test(r.out) && !/invalid_rapt/.test(r.out), 'check: fails and says it was removed or expired');
  }
  {
    const file = tmpFile('.clasprc.json');
    fs.writeFileSync(file, 'not json');
    const r = await runTool(['--check'], { DEPLOY_LOGIN_TOKEN_URL: 'http://127.0.0.1:9/token', DEPLOY_LOGIN_FILE: file });
    check(r.code === 1 && /could not be read/.test(r.out), 'check: fails on a secret that is not the whole file');
    const r2 = await runTool(['--check'], { DEPLOY_LOGIN_TOKEN_URL: 'http://127.0.0.1:9/token', DEPLOY_LOGIN_FILE: savedFile(NARROW) });
    check(r2.code === 1 && /Could not reach Google/.test(r2.out), 'check: fails when Google cannot be reached');
  }

  console.log(fails ? fails + ' failed' : 'all deploy sign-in checks passed');
  process.exit(fails ? 1 : 0);
})();
