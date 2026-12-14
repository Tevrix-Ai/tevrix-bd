// Product link, bold text and links in emails (Code.gs). Run: node tests/js/test_email_format.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../../apps-script/Code.gs'), 'utf8'), ctx);
let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; };
const S = { PRODUCT_NAME: 'HireMinds', PRODUCT_URL: 'https://hireminds.tevrixai.com', SENDER_NAME: 'Panshul Sharma',
  SENDER_TITLE: 'Founder, Tevrix AI', COMPANY_LINE: 'Tevrix AI', SIG_WEBSITE: 'www.tevrixai.com' };
ctx.perAccount_ = (v) => String(v || '');

const draft = 'Hi Emmet,\n\nI saw Evergreen Care is hiring health care assistants.\n\n' +
  '**HireMinds (hireminds.tevrixai.com) interviews every applicant for your HCA roles and gives your team a scored shortlist.**\n\nWorth a look?';
check(ctx.withProduct_(draft, S, 'volume') === draft, 'a draft that already links HireMinds is left as it is');
const old = 'Hi Pat,\n\nShort note on your recruiter role.';
const added = ctx.withProduct_(old, S, 'recruiter_hire');
check(/\*\*See how HireMinds works: hireminds\.tevrixai\.com\*\*$/.test(added), 'older drafts get a bold "See how HireMinds works" line');
check(ctx.withProduct_(old, S, 'partner') === old, 'partner emails (Tevrix services) get no HireMinds line');
check(ctx.withProduct_(old, {}, 'volume') === old, 'no PRODUCT_URL: nothing is added');

const html = ctx.htmlEmail_(draft, Object.assign({ LOGO_URL: 'https://x/logo.png' }, S), false, 'volume');
check(/<strong>HireMinds \(<a href="https:\/\/hireminds\.tevrixai\.com"[^>]*>hireminds\.tevrixai\.com<\/a>\) interviews every applicant/.test(html),
  'HTML: the HireMinds sentence is bold and the address is a link');
check(!/\*\*/.test(html), 'HTML: no asterisks left');
check(/>HireMinds<\/a>/.test(html), 'HTML signature links HireMinds');
const text = ctx.withSignature_(draft, S, false, 'volume');
check(!/\*\*/.test(text) && /HireMinds \(hireminds\.tevrixai\.com\) interviews/.test(text), 'plain text: same words, no asterisks');
check(/HireMinds: https:\/\/hireminds\.tevrixai\.com/.test(text), 'plain-text signature has the HireMinds link');
const partnerSig = ctx.withSignature_('Hi there', S, false, 'partner');
check(!/hireminds/i.test(partnerSig), 'partner signature has no HireMinds link');
const mail = ctx.inlineHtml_('Write to careers@muzz.com or see tevrixai.com.');
check(/careers@muzz\.com/.test(mail) && !/@<a/.test(mail) && /<a href="https:\/\/tevrixai\.com"[^>]*>tevrixai\.com<\/a>\./.test(mail),
  'email addresses stay plain; a web address before a full stop is linked without the stop');
check(ctx.inlineHtml_('<b>hi</b> 3.5 e.g. ok') === '&lt;b&gt;hi&lt;/b&gt; 3.5 e.g. ok', 'HTML in a draft is escaped; numbers and e.g. are not links');
// Designed first email (HireMind AI layout): [cost] and [offer] lines in the draft.
const D = Object.assign({}, S, { PRODUCT_NAME: 'HireMind AI', SENDER_TITLE: 'Founder, Tevrix AI', SIG_EMAIL: 'panshul@tevrixai.com' });
const designed = 'Hi Priya,\n\nSix front-of-house roles went up at Northwind this week.\n\n' +
  '[cost] 150+ applications | for each UK hospitality vacancy in H1 2026. | Jobtrain Talent Insights, Q3 2026\n' +
  '[offer] your barista and host roles\n\nShall I set it up on the barista role? Just reply "yes".';
const parts = ctx.designParts_(designed);
check(parts && parts.offer === 'your barista and host roles' && parts.cost.figure === '150+ applications' &&
  parts.cost.source === 'Jobtrain Talent Insights, Q3 2026' && parts.before.length === 2 && parts.after.length === 1,
  'designParts_ reads the opening, [cost], [offer] and the ask');
check(ctx.designParts_(draft) === null, 'a draft with no [offer] line is not designed');
const dm = ctx.composeSequence_(designed, D, 'volume', true);
check(dm.designed, 'a first email with [offer] uses the layout');
check(!/\[(cost|offer)\]/i.test(dm.text + dm.html), 'no [cost] or [offer] marker reaches the prospect');
check(/The cost of hiring today/.test(dm.html) && /150\+ applications/.test(dm.html) && /Source: Jobtrain Talent Insights, Q3 2026/.test(dm.html),
  'HTML: the cost box shows the figure and its source');
check(/See how HireMind AI works<\/a>/.test(dm.html) && (dm.html.match(/href="https:\/\/hireminds\.tevrixai\.com"/g) || []).length === 1,
  'HTML: one button to the HireMind AI page');
check(/Your first 2–3 hires, free/.test(dm.html) && /We set it up on your barista and host roles\./.test(dm.html), 'HTML: offer panel names their roles');
check((dm.html.match(/Tevrix AI<\/div>/g) || []).length === 1 && !/cid:/.test(dm.html), 'HTML signature: company said once, no logo image');
check(/HireMind AI automates that first round:\n1\. A candidate applies/.test(dm.text) && /See how HireMind AI works: hireminds\.tevrixai\.com/.test(dm.text),
  'plain text: steps and link');
const noCost = ctx.composeSequence_(designed.replace(/^\[cost\].*\n/m, ''), D, 'volume', true);
check(noCost.designed && !/cost of hiring/i.test(noCost.html + noCost.text), 'no [cost] line (India): no cost box');
const fu = ctx.composeSequence_(designed, D, 'volume', false);
check(!fu.designed && !/\[(cost|offer)\]/i.test(fu.text), 'follow-ups keep the plain layout and drop marker lines');
const pt = ctx.composeSequence_(designed, D, 'partner', true);
check(!pt.designed && !/\[(cost|offer)\]|hireminds/i.test(pt.text), 'partner emails never use the layout');
const esc = ctx.composeSequence_(designed.replace('your barista', '<b>x</b> barista'), D, 'volume', true);
check(!/<b>x<\/b>/.test(esc.html), 'HTML: draft text in the offer panel is escaped');
const plainOnly = ctx.composeSequence_(designed, Object.assign({ PLAIN_TEXT_ONLY: 'TRUE' }, D), 'volume', true);
check(plainOnly.html === null, 'PLAIN_TEXT_ONLY sends the designed email as text');
const legacy = ctx.withSignature_('Hi', Object.assign({}, S, { SENDER_TITLE: 'Founder, Tevrix AI' }), false, 'volume');
check((legacy.match(/Tevrix AI/g) || []).length === 1, 'signature does not repeat the company when the title names it');

console.log(fails ? fails + ' failed' : 'all email format checks passed');
process.exit(fails ? 1 : 0);
