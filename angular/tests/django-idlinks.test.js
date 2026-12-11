const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const FX = path.join(__dirname, 'fixtures');
const sortByText = (a, b) => a.text.localeCompare(b.text) || a.href.localeCompare(b.href);

function loadModule(win) {
  global.window = win;
  global.document = win.document;
  delete require.cache[require.resolve('../src/assets/js/django_links.js')];
  return require('../src/assets/js/django_links.js');
}

function fixturePairs() {
  return fs.readdirSync(FX)
    .filter(f => f.endsWith('.expected.json'))
    .map(f => f.slice(0, -'.expected.json'.length));
}

// One characterization test per captured fixture pair — locks results.next,
// stats URL handling, and large-list behavior, not just self/apitokens.
for (const name of fixturePairs()) {
  test(`${name}: id links reproduced through the new pass`, () => {
    const raw = fs.readFileSync(path.join(FX, `${name}.raw.html`), 'utf8');
    const exp = JSON.parse(fs.readFileSync(path.join(FX, `${name}.expected.json`), 'utf8'));
    const dom = new JSDOM(`<div class="response-info">${raw}</div>`, { url: exp.url });
    const mod = loadModule(dom.window);

    const pre = dom.window.document.querySelector('.prettyprint');
    const parsed = mod.parseResponse(pre);
    assert.ok(parsed, 'response parsed');
    mod.applyIdEnhancements(pre, mod.buildIdMap(parsed.data), { id_links: true });

    const got = [...pre.querySelectorAll('a')]
      .map(a => ({ text: a.textContent, href: a.getAttribute('href') }))
      .sort(sortByText);
    assert.deepEqual(got, exp.links.slice().sort(sortByText));
  });
}

test('ID Links alone adds links without Copy ID buttons or duplicate anchors', () => {
  const raw = fs.readFileSync(path.join(FX, 'self-apitokens.raw.html'), 'utf8');
  const exp = JSON.parse(fs.readFileSync(path.join(FX, 'self-apitokens.expected.json'), 'utf8'));
  const dom = new JSDOM(`<div class="response-info">${raw}</div>`, { url: exp.url });
  const mod = loadModule(dom.window);
  const pre = dom.window.document.querySelector('.prettyprint');
  const parsed = mod.parseResponse(pre);
  assert.ok(parsed, 'response parsed');
  const map = mod.buildIdMap(parsed.data);
  mod.applyIdEnhancements(pre, map, { id_links: true });
  const first = pre.querySelectorAll('a').length;
  assert.ok(first > 0);
  mod.applyIdEnhancements(pre, map, { id_links: true });
  assert.equal(pre.querySelectorAll('a').length, first);
  assert.equal(pre.querySelectorAll('button.mist-copy-id').length, 0);
});

test('buildIdMap links privilege IDs on /self (which has no top-level org_id)', () => {
  const dom = new JSDOM('<div></div>', { url: 'https://api.gc1.mist.com/api/v1/self' });
  const mod = loadModule(dom.window);
  const map = mod.buildIdMap({
    email: 'x@y.z',
    privileges: [
      { scope: 'org', org_id: '05007bbb-99c4-4ed3-9fdc-5369128d14a0' },
      { scope: 'site', org_id: '05007bbb-99c4-4ed3-9fdc-5369128d14a0', site_id: '2bf12442-1558-41bd-849e-738d6d4aa1a3' },
      { scope: 'sitegroup', org_id: '05007bbb-99c4-4ed3-9fdc-5369128d14a0', sitegroup_id: 'aaaa1111-2222-3333-4444-555566667777' },
    ],
  });
  assert.equal(map['05007bbb-99c4-4ed3-9fdc-5369128d14a0'],
    'https://api.gc1.mist.com/api/v1/orgs/05007bbb-99c4-4ed3-9fdc-5369128d14a0');
  assert.equal(map['2bf12442-1558-41bd-849e-738d6d4aa1a3'],
    'https://api.gc1.mist.com/api/v1/sites/2bf12442-1558-41bd-849e-738d6d4aa1a3');
  assert.equal(map['aaaa1111-2222-3333-4444-555566667777'],
    'https://api.gc1.mist.com/api/v1/orgs/05007bbb-99c4-4ed3-9fdc-5369128d14a0/sitegroups/aaaa1111-2222-3333-4444-555566667777');
});

test('with both settings on, recognized UUIDs have one copy button and can be copied', async () => {
  const uuid = '05007bbb-99c4-4ed3-9fdc-5369128d14a0';
  const pre = `<pre class="prettyprint">{
  <span class="str">"id"</span><span class="pun">:</span><span class="pln"> </span><span class="str">"${uuid}"</span><span class="pun">,</span>
  <span class="str">"next"</span><span class="pun">:</span><span class="pln"> </span><span class="str">"/api/v1/self?page=2"</span>
}</pre>`;
  const dom = new JSDOM(`<div class="response-info">${pre}</div>`, { url: 'https://api.mist.com/api/v1/self' });
  const mod = loadModule(dom.window);
  const el = dom.window.document.querySelector('.prettyprint');
  const map = { [uuid]: 'https://api.mist.com/api/v1/orgs/' + uuid, '/api/v1/self?page=2': 'https://api.mist.com/api/v1/self?page=2' };
  const opts = { id_links: true, copy_id: true };
  mod.applyIdEnhancements(el, map, opts);
  mod.applyIdEnhancements(el, map, opts);

  assert.equal(el.querySelectorAll('a').length, 2);
  const btns = el.querySelectorAll('button.mist-copy-id');
  assert.equal(btns.length, 1);
  assert.equal(btns[0].getAttribute('aria-label'), `Copy ${uuid}`);
  assert.equal(btns[0].textContent, '', 'button adds no text to the JSON block');

  let written = null;
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { clipboard: { writeText: (v) => { written = v; return Promise.resolve(); } } },
  });
  try {
    btns[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await new Promise(r => setImmediate(r));
  } finally {
    if (orig) Object.defineProperty(globalThis, 'navigator', orig); else delete globalThis.navigator;
  }
  assert.equal(written, uuid);
  assert.ok(btns[0].classList.contains('is-copied'));
});

test('enabling Copy ID in storage adds buttons without links or changes to the response text', async (t) => {
  const uuid = '05007bbb-99c4-4ed3-9fdc-5369128d14a0';
  const other = '2bf12442-1558-41bd-849e-738d6d4aa1a3';
  const dom = new JSDOM(
    `<div class="response-info"><pre class="prettyprint">{
      <span class="str">"org_id"</span>: <span class="str">"${uuid}"</span>,
      <span class="str">"description"</span>: <span class="str">"${other}"</span>
    }</pre></div>`,
    { url: 'https://api.mist.com/api/v1/self' });
  const pre = dom.window.document.querySelector('.prettyprint');
  const originalText = pre.textContent;
  global.browser = { storage: { local: {
    get: async (keys) => keys.includes('copy_id') ? { copy_id: 'true', id_links: 'false' } : {},
  } } };
  t.after(() => { delete global.browser; });

  loadModule(dom.window);
  await new Promise(r => setImmediate(r));

  assert.equal(pre.querySelectorAll('a').length, 0);
  const buttons = pre.querySelectorAll('button.mist-copy-id');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].previousElementSibling.textContent, `"${uuid}"`);
  assert.equal(pre.textContent, originalText);
});
