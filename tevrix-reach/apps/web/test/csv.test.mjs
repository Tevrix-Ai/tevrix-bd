import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../lib/csv.js', import.meta.url), 'utf8');
const { csvToLeads } = await import('data:text/javascript,' + encodeURIComponent(src));

test('maps common headers, joins names, keeps quoted commas and newlines', () => {
  const { leads } = csvToLeads('\uFEFFFirst Name,Last Name,Work Email,Company Name,Notes\r\nAnn,Lee,ann@x.com,"Cafe, One","said ""hi""\nagain"\r\n\r\n');
  assert.deepEqual(leads, [{ email: 'ann@x.com', company: 'Cafe, One', signal: 'said "hi"\nagain', fullName: 'Ann Lee' }]);
});
test('semicolon files work; a missing email column is reported', () => {
  assert.equal(csvToLeads('name;email\nBob;b@x.com').leads[0].email, 'b@x.com');
  assert.match(csvToLeads('name,phone\nBob,1').error, /email/);
  assert.match(csvToLeads('').error, /empty/);
});
