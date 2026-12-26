#!/usr/bin/env node
// Google sign-in for the automatic deploy (SETUP.md, "Automatic deploys").
//
//   node tools/deploy_login.js           sign in as business@ and write ~/.clasprc.json
//   node tools/deploy_login.js --check   test the saved sign-in (the deploy workflow runs this)
//
// It asks Google for Apps Script access only. `clasp login` also asks for Google Cloud access, and the
// Workspace rule "Google Cloud session control" ends every sign-in with that access within 24 hours.
// The file written here is the one clasp 2.4.2 reads, so the workflow still uploads with clasp.
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

// clasp's own app, as published in its source (google/clasp v2.4.2, src/auth.ts). These two values
// name the app. They are public and are not a login.
const CLIENT_ID = '1072944905499-vm2v2i5dvn0a0d2o4ca36i1vge8cvbn0.apps.googleusercontent.com';
const CLIENT_SECRET = 'v6V3fKV_zWU7iw1DrpO1rknX';
const SCOPES = [
  'https://www.googleapis.com/auth/script.projects', // upload the code, save a version
  'https://www.googleapis.com/auth/script.deployments', // move the console to the new version
];
const CLOUD_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
// The two overrides below exist for tests/js/test_deploy_login.js only.
const TOKEN_URL = process.env.DEPLOY_LOGIN_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const RC_PATH = process.env.DEPLOY_LOGIN_FILE || path.join(os.homedir(), '.clasprc.json');
const WAIT_MS = 5 * 60 * 1000;

function authUrl(redirectUri, state) {
  return AUTH_URL + '?' + new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', state: state,
  });
}

/** POSTs a form to Google's token address. Returns {ok, body}. */
async function tokenCall(fields) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(Object.assign({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET }, fields)),
  });
  let body = {};
  try { body = await res.json(); } catch (e) { /* not JSON: treated as a failure below */ }
  return { ok: res.ok && !body.error, body: body };
}

function scopeList(scope) { return String(scope || '').split(/\s+/).filter(Boolean); }
function shortScopes(scope) { return scopeList(scope).map(function (s) { return s.split('/').pop(); }).join(', '); }

/** The file clasp 2.4.2 reads (its "global" sign-in). */
function claspFile(t, now) {
  return {
    token: {
      access_token: t.access_token, refresh_token: t.refresh_token, scope: t.scope,
      token_type: t.token_type || 'Bearer', expiry_date: now + Number(t.expires_in || 0) * 1000,
    },
    oauth2ClientSettings: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: 'http://localhost' },
    isLocalCreds: false,
  };
}

function openBrowser(url) {
  if (process.env.DEPLOY_LOGIN_NO_BROWSER) return;
  const cmd = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', function () {}).unref(); } catch (e) { /* the link is printed too */ }
}

/** Waits for Google to send the browser back to this computer. Returns {code, redirectUri}. */
function waitForCode() {
  return new Promise(function (resolve, reject) {
    const state = crypto.randomBytes(16).toString('hex');
    const servers = [];
    let redirectUri = '';
    const done = function (err, code) {
      servers.forEach(function (s) { s.close(); if (s.closeAllConnections) s.closeAllConnections(); });
      clearTimeout(timer);
      if (err) reject(err); else resolve({ code: code, redirectUri: redirectUri });
    };
    const timer = setTimeout(function () { done(new Error('No sign-in arrived within 5 minutes.')); }, WAIT_MS);
    const onRequest = function (req, res) {
      const q = new URL(req.url, 'http://localhost').searchParams;
      if (!q.get('code') && !q.get('error')) { res.statusCode = 404; res.end(); return; }
      const good = q.get('code') && q.get('state') === state;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<p style="font:16px sans-serif">' + (good ? 'Signed in. Close this tab and go back to the terminal.'
        : 'The sign-in did not complete. Go back to the terminal.') + '</p>');
      if (good) done(null, q.get('code'));
      else done(new Error(q.get('error') ? 'Google answered: ' + q.get('error') : 'The answer did not match this sign-in.'));
    };
    const first = http.createServer(onRequest);
    servers.push(first);
    first.on('error', function (e) { done(e); });
    first.listen(0, '127.0.0.1', function () {
      const port = first.address().port;
      redirectUri = 'http://localhost:' + port;
      const second = http.createServer(onRequest); // the same port on IPv6, where the computer has it
      second.on('error', function () {});
      second.listen(port, '::1');
      servers.push(second);
      const url = authUrl(redirectUri, state);
      console.log('Opening Google in your browser. Sign in as business@tevrixai.com and click Allow.');
      console.log('The screen must list Apps Script projects and deployments only.\n');
      console.log('If no browser opens, paste this link into one on this computer:\n' + url + '\n');
      openBrowser(url);
    });
  });
}

async function login() {
  const got = await waitForCode();
  const r = await tokenCall({ code: got.code, redirect_uri: got.redirectUri, grant_type: 'authorization_code' });
  if (!r.ok) throw new Error('Google refused the sign-in: ' + (r.body.error || 'no answer') + (r.body.error_description ? ' (' + r.body.error_description + ')' : ''));
  const have = scopeList(r.body.scope);
  if (!r.body.refresh_token) throw new Error('Google sent no lasting sign-in. Run this again.');
  if (have.indexOf(CLOUD_SCOPE) >= 0) throw new Error('Google returned Google Cloud access, which this sign-in must not have. Nothing was saved.');
  const missing = SCOPES.filter(function (s) { return have.indexOf(s) < 0; });
  if (missing.length) throw new Error('Not every box was allowed. Run this again and allow both. Missing: ' + shortScopes(missing.join(' ')));
  fs.writeFileSync(RC_PATH, JSON.stringify(claspFile(r.body, Date.now()), null, 2) + '\n', { mode: 0o600 });
  console.log('Saved ' + RC_PATH + '  (access: ' + shortScopes(r.body.scope) + ')\n');
  console.log('Next:');
  console.log('  1. Put the whole file in the GitHub secret CLASPRC_JSON:');
  const win = process.platform === 'win32', put = 'gh secret set CLASPRC_JSON --repo Tevrix-Ai/tevrix-bd';
  console.log('       ' + (win ? 'Get-Content "' + RC_PATH + '" -Raw | ' + put : put + ' < "' + RC_PATH + '"'));
  console.log('  2. Delete the file from this computer:');
  console.log('       ' + (win ? 'Remove-Item' : 'rm') + ' "' + RC_PATH + '"');
  console.log('  3. GitHub > Actions > deploy apps script > Run workflow.');
}

/** Tests the saved sign-in without changing it. Prints Google's reason code, never the sign-in itself. */
async function check() {
  let rc;
  try { rc = JSON.parse(fs.readFileSync(RC_PATH, 'utf8')); } catch (e) {
    console.log('::error::The saved sign-in could not be read. Put the whole .clasprc.json file in the secret CLASPRC_JSON.');
    return 1;
  }
  const refresh = rc && rc.token && rc.token.refresh_token;
  if (!refresh) { console.log('::error::The saved sign-in has no refresh token. Sign in again: node tools/deploy_login.js'); return 1; }
  let r;
  try { r = await tokenCall({ refresh_token: refresh, grant_type: 'refresh_token' }); } catch (e) {
    console.log('::error::Could not reach Google to test the sign-in: ' + e.message);
    return 1;
  }
  if (!r.ok) {
    const code = String(r.body.error || 'no answer'), sub = String(r.body.error_subtype || '');
    const why = sub === 'invalid_rapt' ? 'The Workspace session rule ended it, so it still has Google Cloud access.'
      : code === 'invalid_grant' ? 'It was removed, replaced or left unused for six months.' : 'See the reason code.';
    console.log('::error::Google refused the saved sign-in: ' + code + (sub ? ' / ' + sub : '') + '. ' + why +
      ' Sign in again with: node tools/deploy_login.js (SETUP.md, "Automatic deploys").');
    return 1;
  }
  const scope = r.body.scope || rc.token.scope;
  console.log('Google accepted the saved sign-in. Access: ' + shortScopes(scope) + '.');
  if (scopeList(scope).indexOf(CLOUD_SCOPE) >= 0) {
    console.log('::warning::This sign-in has Google Cloud access, so the Workspace session rule can end it within 24 hours. Replace it with: node tools/deploy_login.js');
  }
  return 0;
}

module.exports = { authUrl: authUrl, claspFile: claspFile, SCOPES: SCOPES, CLIENT_ID: CLIENT_ID };

if (require.main === module) {
  if (typeof fetch !== 'function') { console.error('This needs Node.js 18 or newer.'); process.exit(1); }
  const run = process.argv.indexOf('--check') >= 0 ? check() : login().then(function () { return 0; });
  run.then(function (code) { process.exit(code); }, function (e) { console.error('\n' + e.message); process.exit(1); });
}
