const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'arxiv-zotero-bridge.user.js'), 'utf8');
function harness(responses) {
  const calls = [];
  const stored = new Map([['localWriteCredentials', { key: 'old', serverID: 'local' }]]);
  const sandbox = {
    crypto: webcrypto, console, URL, setTimeout, clearTimeout,
    GM_getValue: key => stored.get(key),
    GM_setValue: (key, value) => stored.set(key, value),
    GM_xmlhttpRequest(request) {
      calls.push(request);
      const response = responses.shift();
      assert.ok(response, 'unexpected request to ' + request.url);
      request.onload({ status: 200, responseText: JSON.stringify(response.body), ...response });
    },
  };
  vm.runInNewContext(source.replace(/  main\(\);\s*\}\)\(\);\s*$/, `
    globalThis.bridge = { saveZoteroItem, buildArxivZoteroItem, buildSibZoteroItem, createLocalItem };
  })();`), sandbox);
  return { calls, ...sandbox.bridge };
}

const meta = {
  arxivId: '2612.12345', title: 'A paper', authors: ['A. Author'], categories: ['cs.AI'],
  abstract: 'Abstract', date: '2026-12-01', doi: '10.1234/test',
};

test('arXiv and Scholar Inbox create unfiled personal items without consulting the desktop selection', async () => {
  const h = harness([{ body: { successful: { 0: { key: 'FIRST123' } } } }, { body: { success: { 0: 'NEXT1234' } } }]);
  const arxiv = h.buildArxivZoteroItem(meta);
  const journal = await h.buildSibZoteroItem({ ...meta, arxivId: '', venue: 'Journal' });
  assert.equal((await h.saveZoteroItem(arxiv)).key, 'FIRST123');
  assert.equal((await h.saveZoteroItem(journal)).key, 'NEXT1234');
  assert.equal(h.calls.length, 2);
  const items = h.calls.map(request => {
    assert.equal(request.url, 'http://127.0.0.1:23119/api/users/0/items');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers['Zotero-API-Key'], 'old');
    const [item] = JSON.parse(request.data);
    assert.deepEqual(item.collections, []);
    for (const field of ['key', 'id', 'notes', 'attachments', 'parentItem']) assert.ok(!(field in item));
    assert.ok(Number.isFinite(Date.parse(item.accessDate)));
    assert.equal(item.DOI, meta.doi);
    assert.equal(item.creators[0].name, meta.authors[0]);
    return item;
  });
  assert.equal(items[0].archiveID, 'arXiv:2612.12345');
  assert.deepEqual(items[0].tags, [{ tag: 'cs.AI', type: 1 }]);
  assert.equal(items[1].itemType, 'journalArticle');
  assert.equal(items[1].publicationTitle, 'Journal');
});

test('expired authorization is renewed once without changing the write target or token', async () => {
  const h = harness([{ status: 401 }, { responseHeaders: 'Zotero-Server-ID: local' },
    { body: { key: 'new', remember: true } }, { body: { success: { 0: 'NEW12345' } } }]);
  const item = await h.saveZoteroItem(h.buildArxivZoteroItem(meta));
  assert.equal(item.key, 'NEW12345');
  assert.equal(h.calls[3].headers['Zotero-API-Key'], 'new');
  assert.equal(h.calls[0].url, h.calls[3].url);
  assert.equal(h.calls[0].headers['Zotero-Write-Token'], h.calls[3].headers['Zotero-Write-Token']);
});

test('batch rejection or missing write access never falls back to the selected collection', async () => {
  for (const response of [{ body: { failed: { 0: { message: 'invalid item' } } } }, { status: 403 }]) {
    const h = harness([response]);
    await assert.rejects(h.saveZoteroItem(h.buildArxivZoteroItem(meta)), /invalid item|HTTP 403/);
    assert.equal(h.calls.length, 1);
  }
});

test('a child attachment keeps its exact parent without updating that parent', async () => {
  const h = harness([{ body: { success: { 0: 'FILE1234' } } }]);
  const child = { itemType: 'attachment', parentItem: 'PARENT23' };
  const result = await h.createLocalItem(child, { key: 'valid', serverID: 'local' }, 'Attach');
  assert.equal(result.key, 'FILE1234');
  assert.deepEqual(JSON.parse(h.calls[0].data), [child]);
  assert.equal(h.calls.length, 1);
});
