/*
 * Builds what the Worker serves, from the same files the Apps Script console uses.
 * A Worker cannot run code from text at run time, so this happens at build time.
 *
 *   node build.mjs
 *
 * dist/web.js    apps-script/Web.gs, unchanged, as a module: makeWeb(globals, root). `globals` are the
 *                Apps Script stand-ins from src/gas.js; `root` plays the script's global object.
 * dist/page.html the console page: apps-script/Dashboard.html, unchanged, with the browser side
 *                (src/gas.js, src/assemble.js, Web.gs, src/client.js) in front of it.
 * dist/page.js   the same page as a module, which is what src/index.js imports.
 * dist/schema.js schema/headers.json as a module.
 * dist/icons.js  the tab icon and the phone home-screen icon from assets/, as base64 text.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(here, p), 'utf8');
const GLOBALS = ['SpreadsheetApp', 'Session', 'CacheService', 'LockService', 'Utilities', 'HtmlService'];
// Tables Web.gs borrows from Code.gs when both sit in one Apps Script project: the countries the sender
// knows, will not send to, or needs a postal address for, and the fingerprint of an approved email.
// Without them an approve would skip those checks.
const CODE_TABLES = ['COUNTRY_TZ', 'COUNTRY_LISTED', 'US_COUNTRIES', 'NO_AUTO_SEND', 'PRINT_FIELDS', 'TEXT_PRINT'];

export function codeTables() {
  const code = read('../apps-script/Code.gs');
  return CODE_TABLES.map((name) => {
    const m = new RegExp('^var ' + name + ' = [\\s\\S]*?;[ \\t]*$', 'm').exec(code);
    if (!m) throw new Error('Code.gs no longer has "var ' + name + ' = ...": the approve checks in Web.gs need it.');
    return m[0];
  }).join('\n');
}

function webModule() {
  const src = read('../apps-script/Web.gs');
  // Everything the page may call: doGet and the ui* functions. Helpers end with "_" and stay private.
  const names = [];
  src.replace(/^function\s+([A-Za-z0-9_]+)\s*\(/gm, (m, n) => { if (n === 'doGet' || (/^ui/.test(n) && !/_$/.test(n))) names.push(n); return m; });
  const text = [
    '// Built from apps-script/Web.gs by worker/build.mjs. Do not edit: change Web.gs and build again.',
    'export const WEB_FUNCTIONS = ' + JSON.stringify(names) + ';',
    'export function makeWeb(__g, __root) {',
    '  return (function () {',
    '    var ' + GLOBALS.map((g) => g + ' = __g.' + g).join(', ') + ';',
    '    // From apps-script/Code.gs:',
    codeTables(),
    '    // apps-script/Web.gs:',
    src,
    '    return { ' + names.join(', ') + ', UI_RUN: UI_RUN };',
    '  }).call(__root || {});',
    '}',
    ''
  ].join('\n');
  return { text, names };
}

/** A module's text as a plain script that leaves `name` on the page. Only for modules without imports. */
function asScript(moduleText, name, exported) {
  if (/^import\s/m.test(moduleText)) throw new Error(name + ': a module with imports cannot go on the page this way.');
  return 'var ' + name + ' = (function () {\n' + moduleText.replace(/^export\s+/gm, '') + '\nreturn { ' + exported.join(', ') + ' };\n})();';
}

function scriptTag(src, what) {
  if (/<\/script/i.test(src)) throw new Error(what + ' contains a closing script tag.');
  return '<script>\n' + src + '\n</script>\n';
}

export function buildAll() {
  const dist = path.join(here, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  const web = webModule();
  fs.writeFileSync(path.join(dist, 'web.js'), web.text);
  // The Sheet's column names, so the Worker can ask for single columns before it has read a header row.
  fs.writeFileSync(path.join(dist, 'schema.js'), '// Built from schema/headers.json by worker/build.mjs. Do not edit.\nexport default ' +
    JSON.stringify(JSON.parse(read('../schema/headers.json'))) + ';\n');

  const page = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
    '<meta name="robots" content="noindex"><title>Tevrix BD Console</title>' +
    '<link rel="icon" type="image/png" href="/icon.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">' +
    '</head><body>\n' +
    scriptTag(asScript(read('src/gas.js'), '__gasLib', ['createGas', 'makeContext']), 'src/gas.js') +
    scriptTag(asScript(read('src/assemble.js'), '__assemble', ['tabsFromData', 'hintsFrom', 'isNotRead', 'StaleHints']), 'src/assemble.js') +
    scriptTag(asScript(web.text, '__webLib', ['makeWeb']) + '\nvar __makeWeb = __webLib.makeWeb;', 'Web.gs') +
    scriptTag(read('src/client.js'), 'src/client.js') +
    read('../apps-script/Dashboard.html') + '\n</body></html>\n';
  fs.writeFileSync(path.join(dist, 'page.html'), page);
  // The Tevrix AI brain mark (cut from console-link/logo.jpg), for the browser tab and a phone's home screen.
  const icon = (f) => fs.readFileSync(path.join(here, 'assets', f)).toString('base64');
  fs.writeFileSync(path.join(dist, 'icons.js'), '// Built from worker/assets by worker/build.mjs. Do not edit.\nexport default ' +
    JSON.stringify({ '/icon.png': icon('icon.png'), '/favicon.ico': icon('icon.png'), '/apple-touch-icon.png': icon('apple-touch-icon.png') }) + ';\n');
  fs.writeFileSync(path.join(dist, 'page.js'), '// Built by worker/build.mjs from apps-script/Dashboard.html. Do not edit.\nexport default ' + JSON.stringify(page) + ';\n');
  return { web: path.join(dist, 'web.js'), page: path.join(dist, 'page.html'), functions: web.names, pageKb: Math.round(Buffer.byteLength(page) / 1024) };
}

/** Kept for the step 1 tests: builds everything, returns where web.js is. */
export function buildWeb() {
  const r = buildAll();
  return { file: r.web, functions: r.functions };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildAll();
  console.log('built dist/web.js (' + r.functions.length + ' functions), dist/page.html and dist/page.js (' + r.pageKb + ' KB)');
}
