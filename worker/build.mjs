/*
 * Wraps apps-script/Web.gs, unchanged, into a module the Worker can import: dist/web.js.
 * A Worker cannot run code from text at run time, so this happens at build time.
 *
 *   node build.mjs
 *
 * dist/web.js exports makeWeb(globals, root): `globals` are the Apps Script stand-ins from
 * src/gas.js, `root` plays the script's global object (where the Run buttons look for Code.gs functions).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const GLOBALS = ['SpreadsheetApp', 'Session', 'CacheService', 'LockService', 'Utilities', 'HtmlService'];

export function buildWeb() {
  const src = fs.readFileSync(path.join(here, '..', 'apps-script', 'Web.gs'), 'utf8');
  // Everything the page may call: doGet and the ui* functions. Helpers end with "_" and stay private.
  const names = [];
  src.replace(/^function\s+([A-Za-z0-9_]+)\s*\(/gm, (m, n) => { if (n === 'doGet' || (/^ui/.test(n) && !/_$/.test(n))) names.push(n); return m; });
  const out = [
    '// Built from apps-script/Web.gs by worker/build.mjs. Do not edit: change Web.gs and build again.',
    'export const WEB_FUNCTIONS = ' + JSON.stringify(names) + ';',
    'export function makeWeb(__g, __root) {',
    '  return (function () {',
    '    var ' + GLOBALS.map((g) => g + ' = __g.' + g).join(', ') + ';',
    src,
    '    return { ' + names.join(', ') + ' };',
    '  }).call(__root || {});',
    '}',
    ''
  ].join('\n');
  const dist = path.join(here, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'web.js'), out);
  return { file: path.join(dist, 'web.js'), functions: names };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildWeb();
  console.log('built ' + path.relative(process.cwd(), r.file) + ' (' + r.functions.length + ' functions)');
}
