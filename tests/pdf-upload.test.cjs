const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { createHash, webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'arxiv-zotero-bridge.user.js'), 'utf8');
const instrumented = source.replace(/  main\(\);\s*\}\)\(\);\s*$/, `
  globalThis.bridge = { rawRequest, uploadPdfBody, runLocalUploadRelay, waitForUploadState, localUploadUrl, main, CONFIG, PDF_UPLOAD };
})();`);
assert.notEqual(instrumented, source, 'The test harness must expose functions without starting the page UI');

function harness({ origin = 'http://127.0.0.1:23119', gmRequest, nativeFetch = fetch,
  startRelay = true, timeout = 120000, onWrite, suspendTimers = false } = {}) {
  const values = new Map();
  const listeners = new Map();
  let nextListener = 0;
  const timers = new Set();
  const tabs = [];
  const contexts = [];
  let maxMessageBytes = 0;
  const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  function context(url) {
    const sandbox = {
      URL, URLSearchParams, Uint8Array, ArrayBuffer, DataView, TextEncoder, Blob,
      AbortController, crypto: webcrypto, btoa, atob, console,
      location: new URL(url), document: { title: '', body: { textContent: '' } },
      window: Object.assign(new EventTarget(), { close() {} }), fetch: nativeFetch,
      setTimeout(callback, ms) {
        if (suspendTimers) {
          const timer = { callback, ms };
          timers.add(timer);
          return timer;
        }
        const timer = setTimeout(() => { timers.delete(timer); callback(); }, ms);
        timers.add(timer);
        return timer;
      },
      clearTimeout(timer) { clearTimeout(timer); timers.delete(timer); },
      GM_getValue(key, fallback) { return values.has(key) ? copy(values.get(key)) : fallback; },
      GM_setValue(key, value) {
        const bytes = Buffer.byteLength(JSON.stringify({ key, value }));
        maxMessageBytes = Math.max(maxMessageBytes, bytes);
        assert.ok(bytes < 2 * 1048576, 'Private storage messages must stay bounded, even for large PDFs');
        values.set(key, copy(value));
        onWrite?.(key, value, values);
        for (const listener of listeners.values()) {
          if (listener.key === key) listener.callback(key, undefined, copy(values.get(key)), true);
        }
      },
      GM_deleteValue(key) { values.delete(key); },
      GM_addValueChangeListener(key, callback) {
        const id = ++nextListener;
        listeners.set(id, { key, callback });
        return id;
      },
      GM_removeValueChangeListener(id) { listeners.delete(id); },
      GM_xmlhttpRequest: gmRequest || (() => { throw new Error('Large binary bodies must not use GM_xmlhttpRequest'); }),
      GM_openInTab(url, options) {
        assert.deepEqual(Object.keys(options).sort(), ['active', 'setParent']);
        assert.equal(options.active, false);
        assert.equal(new URL(url).origin, origin);
        const tab = { closed: false, close() {
          if (this.closed) return;
          this.closed = true;
          this.onclose?.();
        } };
        tabs.push(tab);
        if (startRelay) {
          const relay = context(url);
          relay.bridge.PDF_UPLOAD.timeout = timeout;
          relay.bridge.main();
        }
        return tab;
      },
    };
    const result = vm.createContext(sandbox);
    vm.runInContext(instrumented, result);
    result.bridge.CONFIG.apiBases = [`${origin}/api`];
    result.bridge.PDF_UPLOAD.timeout = timeout;
    contexts.push(result);
    return result;
  }
  const page = context('https://arxiv.org/abs/2606.19980');
  return { page, values, tabs, contexts, listeners, timers, get maxMessageBytes() { return maxMessageBytes; },
    close() { for (const timer of timers) clearTimeout(timer); }, context };
}

async function withDeadline(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The event did not settle the wait without timers')), 1000);
    })]);
  } finally { clearTimeout(timer); }
}

test('storage acknowledgements advance without timers and include acknowledgements already cached', async (t) => {
  const h = harness({ suspendTimers: true });
  t.after(() => h.close());
  const key = 'pdfUpload:eventTest';
  let resolved = false;
  const accept = (state) => state.state === 'ack' && state.index === 7;
  const waiting = h.page.bridge.waitForUploadState(key, accept, Date.now() + 10000)
    .then((state) => { resolved = true; return state; });
  h.page.GM_setValue(key, { state: 'ack', index: 6 });
  await Promise.resolve();
  assert.equal(resolved, false, 'Another chunk acknowledgement must not advance this chunk');
  h.page.GM_setValue(key, { state: 'ack', index: 7 });
  assert.equal((await withDeadline(waiting)).index, 7);
  assert.equal((await withDeadline(h.page.bridge.waitForUploadState(key, accept, Date.now() + 10000))).index, 7);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.timers.size, 0);
});

test('closing the transfer tab rejects immediately even when timers cannot run', async (t) => {
  const h = harness({ suspendTimers: true, startRelay: false });
  t.after(() => h.close());
  const pending = h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/CLOSED',
    headers: {}, body: new Uint8Array(8 * 1048576) });
  h.tabs[0].close();
  await assert.rejects(withDeadline(pending), /transfer tab was closed/);
  assert.equal(h.values.size, 0);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.tabs[0].onclose, undefined);
});

test('state errors and expired deadlines reject and clean up event listeners', async (t) => {
  const h = harness({ suspendTimers: true });
  t.after(() => h.close());
  const key = 'pdfUpload:errorTest';
  const pending = h.page.bridge.waitForUploadState(key, (state) => state.state === 'ack', Date.now() + 10000);
  h.page.GM_setValue(key, { state: 'error', message: 'Local write failed', status: 507 });
  await assert.rejects(withDeadline(pending), (error) => error.message === 'Local write failed' && error.status === 507);
  h.page.GM_setValue(key, { state: 'ack' });
  await assert.rejects(withDeadline(h.page.bridge.waitForUploadState(key, () => true, Date.now() - 1)), /transfer timed out/);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.timers.size, 0);
});

test('a 70 MiB binary PDF reaches a same-origin HTTP server byte-for-byte, using bounded messages', async (t) => {
  const body = new Uint8Array(70 * 1048576 + 37);
  for (let i = 0; i < body.length; i++) body[i] = i % 256;
  const expectedHash = createHash('sha256').update(body).digest('hex');
  let receivedBytes = 0;
  let actualHash;
  let headers;
  const server = http.createServer((req, res) => {
    const hash = createHash('sha256');
    headers = req.headers;
    assert.equal(req.url, '/api/local/uploads/TESTUPLOAD');
    req.on('data', (chunk) => { receivedBytes += chunk.length; hash.update(chunk); });
    req.on('end', () => { actualHash = hash.digest('hex'); res.writeHead(201); res.end(); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  let nativeCalls = 0;
  const h = harness({ origin, nativeFetch(url, options) {
    nativeCalls++;
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    return fetch(url, options);
  } });
  t.after(() => h.close());
  const progress = [];
  await h.page.bridge.uploadPdfBody({ url: `${origin}/api/local/uploads/TESTUPLOAD`, body,
    headers: { 'Content-Type': 'application/pdf', 'Zotero-Allowed-Request': 'true' },
    onProgress: (event) => progress.push(event) });
  assert.equal(receivedBytes, body.length);
  assert.equal(actualHash, expectedHash);
  assert.equal(headers['content-type'], 'application/pdf');
  assert.equal(headers['zotero-allowed-request'], 'true');
  assert.equal(nativeCalls, 1);
  assert.ok(h.maxMessageBytes < 2 * 1048576);
  assert.equal(progress.at(-2).loaded, body.length);
  assert.equal(progress.at(-1).stage, 'importing');
  assert.equal(h.values.size, 0);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.tabs.length, 1);
  assert.equal(h.tabs[0].closed, true);
});

test('small files keep the GM route and do not open a relay tab', async (t) => {
  let sent;
  const h = harness({ gmRequest(options) {
    sent = options;
    options.onload({ status: 201, responseText: '' });
    return { abort() {} };
  } });
  t.after(() => h.close());
  const body = new Uint8Array([0, 10, 34, 92, 128, 255]);
  await h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/SMALL', body,
    headers: { 'Content-Type': 'application/pdf' } });
  assert.deepEqual(new Uint8Array(sent.data), body);
  assert.equal(sent.redirect, 'error');
  assert.equal(h.tabs.length, 0);
});

test('a silent GM transport failure times out, aborts, and ignores late progress', async (t) => {
  let sent;
  let aborted = false;
  let progress = 0;
  const h = harness({ gmRequest(options) { sent = options; return { abort() { aborted = true; options.onabort(); } }; } });
  t.after(() => h.close());
  await assert.rejects(h.page.bridge.rawRequest({ url: 'http://127.0.0.1:23119/api/', timeout: 20,
    onProgress: () => progress++ }), /transport did not respond/);
  assert.equal(aborted, true);
  sent.onprogress({ loaded: 1 });
  sent.onload({ status: 200 });
  assert.equal(progress, 0);
});

test('abort, HTTP errors, and synchronous exceptions settle requests', async (t) => {
  for (const mode of ['abort', 'http', 'throw']) {
    const h = harness({ gmRequest(options) {
      if (mode === 'throw') throw new Error('message port disconnected');
      if (mode === 'abort') options.onabort();
      else options.onload({ status: 413, responseText: 'too large' });
      return { abort() {} };
    } });
    t.after(() => h.close());
    await assert.rejects(h.page.bridge.rawRequest({ url: 'http://127.0.0.1:23119/api/' }),
      mode === 'throw' ? /port disconnected/ : mode === 'abort' ? /aborted/ : /413/);
  }
});

test('blocked relay startup times out and removes its private job and tab', async (t) => {
  const h = harness({ startRelay: false, timeout: 30 });
  t.after(() => h.close());
  await assert.rejects(h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/BLOCKED',
    headers: {}, body: new Uint8Array(8 * 1048576) }), /transfer timed out/);
  assert.equal(h.values.size, 0);
  assert.equal(h.tabs[0].closed, true);
});

test('native upload errors are reported and cleaned up, without reporting success', async (t) => {
  const h = harness({ nativeFetch: async () => ({ ok: false, status: 400, text: async () => 'MD5 mismatch' }) });
  t.after(() => h.close());
  await assert.rejects(h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/FAIL',
    headers: {}, body: new Uint8Array(8 * 1048576) }), /400: MD5 mismatch/);
  assert.equal(h.values.size, 0);
  assert.equal(h.tabs[0].closed, true);
});

test('a native upload with no response is aborted at the transfer deadline', async (t) => {
  let aborted = false;
  let started = false;
  const h = harness({ timeout: 3000, nativeFetch: (_url, { signal }) => new Promise((_resolve, reject) => {
    started = true;
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
  }) });
  t.after(() => h.close());
  await assert.rejects(h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/HANG',
    headers: {}, body: new Uint8Array(8 * 1048576) }), /aborted|timed out/);
  // Allow the relay's own abort callback to run if the source deadline won the race.
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(started, true);
  assert.equal(aborted, true);
  assert.equal(h.tabs[0].closed, true);
  assert.equal(h.values.size, 0, 'Late relay errors must not recreate a cleaned-up transfer');
});

test('out-of-order chunks are rejected before any bytes reach the server', async (t) => {
  let calls = 0;
  const h = harness({ nativeFetch: async () => { calls++; throw new Error('unexpected fetch'); },
    onWrite(key, value, values) {
      if (value.state === 'chunk') values.set(key, { ...value, index: value.index + 1 });
    } });
  t.after(() => h.close());
  await assert.rejects(h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/BADCHUNK',
    headers: {}, body: new Uint8Array(8 * 1048576) }), /Invalid PDF transfer chunk/);
  assert.equal(calls, 0);
  assert.equal(h.values.size, 0);
});

test('missing, expired, and forged relay jobs never issue an upload', async (t) => {
  let calls = 0;
  const h = harness({ timeout: 20, nativeFetch: async () => { calls++; throw new Error('unexpected fetch'); } });
  t.after(() => h.close());
  const id = 'a'.repeat(32);
  const relay = h.context(`http://127.0.0.1:23119/connector/ping#arxiv-zotero-upload=${id}`);
  await relay.bridge.runLocalUploadRelay(id);
  h.values.set('pdfUpload:' + id, { state: 'start', size: 1, deadline: Date.now() - 1000 });
  await relay.bridge.runLocalUploadRelay(id);
  assert.equal(calls, 0);
});

test('the relay tolerates a delayed initial storage notification', async (t) => {
  const h = harness({ onWrite(key, value, values) {
    if (value.state === 'start' && !value.delayed) {
      values.delete(key);
      setTimeout(() => h.page.GM_setValue(key, { ...value, state: 'start', delayed: true }), 80);
    }
  }, nativeFetch: async () => ({ ok: true, status: 201 }) });
  t.after(() => h.close());
  await h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/DELAYED',
    headers: {}, body: new Uint8Array(8 * 1048576) });
  assert.equal(h.values.size, 0);
  assert.equal(h.tabs[0].closed, true);
});

test('navigating the source page away removes the transfer and closes its tab', async (t) => {
  const h = harness({ startRelay: false });
  t.after(() => h.close());
  const pending = h.page.bridge.uploadPdfBody({ url: 'http://127.0.0.1:23119/api/local/uploads/NAVIGATED',
    headers: {}, body: new Uint8Array(8 * 1048576) });
  h.page.window.dispatchEvent(new Event('pagehide'));
  await assert.rejects(pending, /transfer tab was closed/);
  assert.equal(h.values.size, 0);
  assert.equal(h.tabs[0].closed, true);
});

test('upload destinations are restricted to the configured local receiver', async (t) => {
  const h = harness();
  t.after(() => h.close());
  for (const url of [
    'https://example.com/api/local/uploads/ABC',
    'http://127.0.0.1:9999/api/local/uploads/ABC',
    'http://user:password@127.0.0.1:23119/api/local/uploads/ABC',
    'http://127.0.0.1:23119/connector/saveItems',
    'http://127.0.0.1:23119/api/local/uploads/ABC?redirect=example.com',
  ]) {
    assert.throws(() => h.page.bridge.localUploadUrl(url), /unexpected local upload address/);
  }
});
