// Shared by the tests and the timing run: load the sample Sheet, and turn tabs into the Sheets API's shape.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildWeb, codeTables } from '../build.mjs';
import { createGas, dateToSerial } from '../src/gas.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const read = (p) => fs.readFileSync(path.join(repo, p), 'utf8');
export const OFFSET_MIN = 330; // Asia/Kolkata

const isDate = (v) => Object.prototype.toString.call(v) === '[object Date]';
const filled = (v) => v !== '' && v !== null && v !== undefined;

/** Tabs as arrays -> what values:batchGet returns: dates as serial numbers, rows cut after the last filled cell. */
export function toApiValues(rows) {
  const out = rows.map((r) => {
    const row = r.map((v) => (isDate(v) ? dateToSerial(v, OFFSET_MIN) : v === null || v === undefined ? '' : v));
    while (row.length && !filled(row[row.length - 1])) row.pop();
    return row;
  });
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

/** The console's own sample Sheet and Web.gs, running on the existing stand-in (console/preview/fakegas.js). */
export function bootFake(user, opts) {
  const ctx = vm.createContext({ console, Intl, Date, Math, JSON, Object, Array, String, Number, Boolean, Error, RegExp, encodeURIComponent, unescape });
  vm.runInContext(read('console/preview/fakegas.js'), ctx);
  vm.runInContext(read('console/preview/sample.js'), ctx);
  ctx.env = vm.runInContext('__fakeGAS', ctx).install({
    sheets: vm.runInContext('__sample.sheets', ctx), activeUser: user, effectiveUser: 'bd@tevrix.example',
    editors: [user], url: 'https://docs.google.com/spreadsheets/d/preview/edit'
  });
  // In Apps Script, Web.gs sees the sender's country tables from Code.gs. Tests of actions need them here too.
  if (opts && opts.codeTables) vm.runInContext(codeTables(), ctx);
  vm.runInContext(read('apps-script/Web.gs'), ctx);
  return ctx;
}

/** Web.gs as the Worker will run it: built into a module, on the Sheet-backed stand-in. */
export async function bootWorkerWeb() {
  const built = buildWeb();
  const { makeWeb } = await import(pathToFileURL(built.file).href + '?t=' + Date.now());
  const gas = createGas();
  return { gas, web: makeWeb(gas.globals, {}) };
}
