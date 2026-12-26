// CSV -> lead rows. Handles quoted fields, embedded commas/newlines, CRLF, a BOM, and ; or tab separators.
const FIELDS = {
  email: ['email', 'emailaddress', 'workemail', 'mail'],
  fullName: ['fullname', 'name', 'contact', 'contactname'],
  firstName: ['firstname', 'first'],
  lastName: ['lastname', 'last', 'surname'],
  title: ['title', 'jobtitle', 'role', 'position'],
  company: ['company', 'companyname', 'organization', 'organisation', 'account'],
  domain: ['domain', 'website', 'companydomain'],
  country: ['country', 'location'],
  companySize: ['companysize', 'employees', 'size'],
  signal: ['signal', 'note', 'notes', 'reason'],
};

export function parseCsv(input) {
  const text = String(input).replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean));
}

export function csvToLeads(text) {
  const [head, ...body] = parseCsv(text);
  if (!head) return { leads: [], error: 'The file is empty.' };
  const cols = head.map((h) => {
    const k = h.toLowerCase().replace(/[^a-z]/g, '');
    return Object.keys(FIELDS).find((f) => FIELDS[f].includes(k));
  });
  if (!cols.includes('email')) return { leads: [], error: 'No "email" column found in the first row.' };
  const leads = body.map((r) => {
    const o = {};
    cols.forEach((f, i) => { if (f && r[i] && !o[f]) o[f] = r[i]; });
    const { firstName, lastName, ...lead } = o;
    if (!lead.fullName && (firstName || lastName)) lead.fullName = [firstName, lastName].filter(Boolean).join(' ');
    return lead;
  });
  return { leads, error: null };
}
