// ==UserScript==
// @name         arXiv ↔ Zotero Bridge
// @namespace    https://arxiv.org/
// @version      0.6.0
// @description  Show whether an arXiv paper is in local Zotero and open its existing PDF attachment.
// @author       EricJin2002
// @icon         https://arxiv.org/static/browse/0.3.4/images/icons/apple-touch-icon.png
// @license      MIT
// @homepageURL  https://github.com/EricJin2002/arxiv-zotero-bridge
// @supportURL   https://github.com/EricJin2002/arxiv-zotero-bridge/issues
// @downloadURL  https://raw.githubusercontent.com/EricJin2002/arxiv-zotero-bridge/main/arxiv-zotero-bridge.user.js
// @updateURL    https://raw.githubusercontent.com/EricJin2002/arxiv-zotero-bridge/main/arxiv-zotero-bridge.user.js
// @match        https://arxiv.org/abs/*
// @match        https://www.arxiv.org/abs/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      127.0.0.1
// @connect      localhost
// @connect      arxiv.org
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    apiBases: [
      'http://127.0.0.1:23119/api',
      'http://localhost:23119/api',
    ],
    requestTimeoutMs: 4500,
    debug: true,
    maxSearchResults: 50,
    autoLaunchZotero: true,
    autoLaunchCooldownMs: 60000,
    startupWaitMs: 15000,
  };

  const SELECTORS = {
    insertTargets: [
      '.full-text',
      '.extra-services',
      '.download-pdf',
      'main .leftcolumn',
      '#content',
    ],
    title: 'h1.title',
  };

  const log = (...args) => CONFIG.debug && console.debug('[arXiv Zotero]', ...args);

  function getArxivId(url = location.href) {
    const match = new URL(url).pathname.match(/^\/abs\/([^/?#]+)/i);
    if (!match) return null;

    const decoded = decodeURIComponent(match[1]).trim();
    const withoutVersion = decoded.replace(/v\d+$/i, '');
    return /^(?:[a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})$/i.test(withoutVersion)
      ? withoutVersion
      : null;
  }

  function getPageTitle() {
    const raw = document.querySelector(SELECTORS.title)?.textContent || '';
    return raw.replace(/^\s*Title:\s*/i, '').replace(/\s+/g, ' ').trim();
  }

  function normalizeText(value) {
    return String(value || '')
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  function gmRequestOnce(base, path) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url: `${base}${path}`,
        headers: {
          // Required by Zotero for requests initiated by browser extensions/userscripts.
          'Zotero-Allowed-Request': 'true',
        },
        timeout: CONFIG.requestTimeoutMs,
        onload(response) {
          if (response.status >= 200 && response.status < 300) {
            try {
              resolve(JSON.parse(response.responseText));
            } catch (error) {
              reject(new Error(`Zotero returned invalid JSON: ${error.message}`));
            }
            return;
          }
          const error = new Error(`Zotero HTTP ${response.status}`);
          error.status = response.status;
          reject(error);
        },
        ontimeout: () => reject(Object.assign(new Error('Zotero request timed out'), { offline: true })),
        onerror: () => reject(Object.assign(new Error('Cannot connect to Zotero'), { offline: true })),
      });
    });
  }

  function gmPostOnce(base, path, body) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: `${base}${path}`,
        headers: {
          'Content-Type': 'application/json',
          'X-Zotero-Connector-API-Version': '3',
          'Zotero-Allowed-Request': 'true',
        },
        data: JSON.stringify(body),
        timeout: 15000,
        onload(response) {
          if (response.status >= 200 && response.status < 300) {
            resolve(response);
            return;
          }
          const error = new Error(`Zotero HTTP ${response.status}: ${response.responseText || 'save failed'}`);
          error.status = response.status;
          reject(error);
        },
        ontimeout: () => reject(Object.assign(new Error('Zotero save timed out'), { offline: true })),
        onerror: (response) => reject(Object.assign(
          new Error(response?.error || 'Cannot send item to Zotero'),
          { offline: true },
        )),
      });
    });
  }

  function rawRequest({ method = 'GET', url, headers = {}, data, responseType = 'text', timeout = 30000, onProgress }) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method, url, headers, data, responseType, timeout,
        onprogress(event) {
          onProgress?.({ loaded: event.loaded || 0, total: event.total || 0, lengthComputable: Boolean(event.lengthComputable) });
        },
        onload(response) {
          if (response.status >= 200 && response.status < 400) resolve(response);
          else reject(Object.assign(new Error(`HTTP ${response.status}: ${response.responseText || 'request failed'}`), { status: response.status }));
        },
        ontimeout: () => reject(Object.assign(new Error('Request timed out'), { offline: true })),
        onerror: (response) => reject(Object.assign(new Error(response?.error || 'Network request failed'), { offline: true })),
      });
    });
  }

  async function gmRequest(path) {
    let lastError;
    for (const base of CONFIG.apiBases) {
      try {
        const result = await gmRequestOnce(base, path);
        log('Connected through', base);
        return result;
      } catch (error) {
        lastError = error;
        log('Connection attempt failed', base, error);
        // A real HTTP response proves the host is reachable; changing hostname will not help.
        if (error.status) throw error;
      }
    }
    throw lastError || Object.assign(new Error('Cannot connect to Zotero'), { offline: true });
  }

  async function gmRequestText(path) {
    let lastError;
    for (const base of CONFIG.apiBases) {
      try {
        const response = await rawRequest({
          url: `${base}${path}`,
          headers: { 'Zotero-Allowed-Request': 'true' },
        });
        return response.responseText || '';
      } catch (error) {
        lastError = error;
        if (error.status && error.status !== 404) throw error;
      }
    }
    throw lastError || new Error('Cannot read Zotero attachment file status');
  }

  async function connectorPost(path, body) {
    let lastError;
    for (const apiBase of CONFIG.apiBases) {
      const base = apiBase.replace(/\/api$/, '');
      try {
        const result = await gmPostOnce(base, path, body);
        log('Connector request succeeded through', base);
        return result;
      } catch (error) {
        lastError = error;
        log('Connector request failed', base, error);
        if (error.status) throw error;
      }
    }
    throw lastError || new Error('Cannot save to Zotero');
  }

  async function searchZotero(query, { topOnly = false } = {}) {
    const endpoint = topOnly ? '/users/0/items/top' : '/users/0/items';
    const params = new URLSearchParams({
      q: query,
      qmode: 'everything',
      limit: String(CONFIG.maxSearchResults),
      format: 'json',
      include: 'data',
      v: '3',
    });
    return gmRequest(`${endpoint}?${params}`);
  }

  function searchableItemText(item) {
    const data = item?.data || {};
    const creators = (data.creators || [])
      .map((creator) => `${creator.firstName || ''} ${creator.lastName || ''} ${creator.name || ''}`)
      .join(' ');
    const tags = (data.tags || []).map((tag) => tag.tag).join(' ');
    return [
      data.title,
      data.url,
      data.DOI,
      data.extra,
      data.archive,
      data.archiveLocation,
      data.publicationTitle,
      data.filename,
      creators,
      tags,
    ].filter(Boolean).join('\n');
  }

  function extractArxivIds(value) {
    const text = String(value || '');
    const ids = new Set();
    const pattern = /(?:arxiv\s*:\s*|arxiv\.org\/(?:abs|pdf)\/)?((?:[a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5}))(?:v\d+)?/gi;
    for (const match of text.matchAll(pattern)) ids.add(match[1].toLowerCase());
    return ids;
  }

  function scoreCandidate(item, arxivId, pageTitle) {
    const data = item?.data || {};
    const text = searchableItemText(item);
    const exactId = extractArxivIds(text).has(arxivId.toLowerCase());
    const exactUrl = new RegExp(`arxiv\\.org\\/(?:abs|pdf)\\/${arxivId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:v\\d+)?(?:\\.pdf)?(?:$|[?#/])`, 'i')
      .test(text);
    const exactTitle = pageTitle && normalizeText(data.title) === normalizeText(pageTitle);
    return (exactId ? 100 : 0) + (exactUrl ? 30 : 0) + (exactTitle ? 10 : 0);
  }

  async function findZoteroItemByArxivId(arxivId, pageTitle) {
    const byId = await searchZotero(arxivId);
    let candidates = byId
      .map((item) => ({ item, score: scoreCandidate(item, arxivId, pageTitle) }))
      .filter(({ item, score }) => score >= 100 && item.data?.itemType !== 'attachment');

    if (!candidates.length && pageTitle) {
      const byTitle = await searchZotero(pageTitle, { topOnly: true });
      candidates = byTitle
        .map((item) => ({ item, score: scoreCandidate(item, arxivId, pageTitle) }))
        .filter(({ score }) => score >= 10);
    }

    if (!candidates.length) return { status: 'missing' };
    candidates.sort((a, b) => b.score - a.score);
    const bestScore = candidates[0].score;
    const best = candidates.filter((candidate) => candidate.score === bestScore);
    const uniqueKeys = new Set(best.map(({ item }) => item.key || item.data?.key));

    if (uniqueKeys.size > 1) {
      log('Ambiguous Zotero matches', best.map(({ item, score }) => ({ key: item.key, score, title: item.data?.title })));
      return { status: 'ambiguous', matches: best.map(({ item }) => item) };
    }
    return { status: 'found', item: best[0].item };
  }

  function isPdfAttachment(item) {
    const data = item?.data || {};
    return data.itemType === 'attachment' && (
      data.contentType === 'application/pdf' || /\.pdf(?:$|[?#])/i.test(data.filename || data.url || '')
    );
  }

  function pdfPriority(item) {
    const data = item.data || {};
    const text = `${data.title || ''} ${data.url || ''} ${data.filename || ''}`;
    let score = 0;
    if (/arxiv\.org\/pdf\//i.test(text)) score += 20;
    if (/arxiv/i.test(text)) score += 10;
    if (data.linkMode !== 'linked_url') score += 2;
    return score;
  }

  async function getAllPdfAttachmentRecords(item) {
    const key = item.key || item.data?.key;
    if (!key) return [];
    const children = await gmRequest(`/users/0/items/${encodeURIComponent(key)}/children?format=json&include=data`);
    return children.filter(isPdfAttachment).sort((a, b) => pdfPriority(b) - pdfPriority(a));
  }

  async function attachmentHasLocalFile(attachment) {
    const key = attachment.key || attachment.data?.key;
    if (!key) return false;
    try {
      const url = await gmRequestText(`/users/0/items/${encodeURIComponent(key)}/file/view/url`);
      return Boolean(url.trim());
    } catch (_error) {
      return false;
    }
  }

  async function getPdfAttachments(item) {
    const records = await getAllPdfAttachmentRecords(item);
    const availability = await Promise.all(records.map(attachmentHasLocalFile));
    return records.filter((_record, index) => availability[index]);
  }

  function openPdfInZotero(attachment) {
    const key = attachment.key || attachment.data?.key;
    if (!key) throw new Error('PDF attachment has no Zotero key');
    location.href = `zotero://open-pdf/library/items/${encodeURIComponent(key)}`;
  }

  function metaContents(name) {
    return [...document.querySelectorAll(`meta[name="${name}"]`)]
      .map((node) => node.content?.trim())
      .filter(Boolean);
  }

  function firstMeta(...names) {
    for (const name of names) {
      const value = metaContents(name)[0];
      if (value) return value;
    }
    return '';
  }

  function getAbstract() {
    const raw = document.querySelector('blockquote.abstract, .abstract.mathjax')?.textContent || '';
    return raw.replace(/^\s*Abstract:\s*/i, '').replace(/\s+/g, ' ').trim();
  }

  function getDoi() {
    const candidates = [
      ...metaContents('citation_doi'),
      ...metaContents('dc.identifier'),
      document.querySelector('.doi a')?.textContent || '',
    ];
    for (const candidate of candidates) {
      const match = candidate.match(/10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i);
      if (match) return match[0].replace(/[.,;]+$/, '');
    }
    return '';
  }

  function getCategories() {
    const values = [
      ...metaContents('citation_keywords'),
      ...metaContents('keywords'),
      document.querySelector('.primary-subject')?.textContent || '',
    ];
    return [...new Set(values
      .flatMap((value) => value.split(/[,;]/))
      .map((value) => value.trim())
      .filter(Boolean))];
  }

  function buildZoteroItem(arxivId) {
    const title = firstMeta('citation_title', 'dc.title') || getPageTitle();
    const authors = metaContents('citation_author');
    const date = firstMeta('citation_date', 'dc.date');
    const canonicalUrl = `https://arxiv.org/abs/${arxivId}`;
    const categories = getCategories();
    const doi = getDoi();

    if (!title || !authors.length) {
      throw new Error('arXiv metadata is incomplete (title or authors missing)');
    }

    return {
      id: `arxiv-${arxivId.replace(/[^a-z0-9]/gi, '-')}`,
      itemType: 'preprint',
      title,
      creators: authors.map((name) => ({ creatorType: 'author', name })),
      abstractNote: getAbstract(),
      date,
      DOI: doi,
      url: canonicalUrl,
      repository: 'arXiv',
      archiveID: `arXiv:${arxivId}`,
      libraryCatalog: 'arXiv.org',
      extra: `arXiv:${arxivId}${categories.length ? ` [${categories.join(', ')}]` : ''}`,
      accessDate: 'CURRENT_TIMESTAMP',
      tags: categories.map((tag) => ({ tag })),
      notes: [],
      // PDF is imported in a second, observable step after Zotero creates the
      // parent item. This avoids Connector's opaque asynchronous downloader.
      attachments: [],
    };
  }

  async function addToZotero(arxivId) {
    const sessionID = `arxiv-bridge-${crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`}`;
    const item = buildZoteroItem(arxivId);
    await connectorPost('/connector/saveItems', {
      items: [item],
      uri: `https://arxiv.org/abs/${arxivId}`,
      sessionID,
    });
  }

  const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  async function atStage(label, operation) {
    try {
      return await operation();
    } catch (error) {
      throw Object.assign(new Error(`${label}: ${error?.message || error}`), { status: error?.status, cause: error });
    }
  }

  function invokeZotero({ userInitiated = false } = {}) {
    const uri = 'zotero://select/library';
    if (userInitiated) {
      location.href = uri;
      return;
    }
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.src = uri;
    document.body.appendChild(frame);
    setTimeout(() => frame.remove(), 3000);
  }

  function tryAutoLaunchZotero() {
    if (!CONFIG.autoLaunchZotero) return false;
    const now = Date.now();
    const lastAttempt = Number(GM_getValue('lastAutoLaunchAt', 0));
    if (now - lastAttempt < CONFIG.autoLaunchCooldownMs) return false;
    GM_setValue('lastAutoLaunchAt', now);
    log('Attempting to launch Zotero automatically');
    invokeZotero();
    return true;
  }

  async function zoteroIsReachable() {
    for (const base of CONFIG.apiBases) {
      try {
        await rawRequest({
          url: `${base}/`,
          headers: { 'Zotero-Allowed-Request': 'true' },
          timeout: 1500,
        });
        return true;
      } catch (_error) {
        // Try the other loopback hostname.
      }
    }
    return false;
  }

  async function waitForZoteroStartup(ui, arxivId) {
    const deadline = Date.now() + CONFIG.startupWaitMs;
    while (Date.now() < deadline) {
      await delay(1000);
      if (await zoteroIsReachable()) {
        await checkZotero(ui, arxivId);
        return;
      }
    }
    renderStatus(ui, {
      text: 'Zotero connection unavailable',
      tone: 'warn',
      action: { label: 'Start Zotero', onClick: () => startZotero(ui, arxivId) },
    });
  }

  function startZotero(ui, arxivId) {
    renderStatus(ui, { text: 'Starting Zotero…', progress: { percent: null } });
    invokeZotero({ userInitiated: true });
    void waitForZoteroStartup(ui, arxivId);
  }

  function parseResponseHeaders(rawHeaders) {
    const headers = {};
    for (const line of String(rawHeaders || '').split(/\r?\n/)) {
      const separator = line.indexOf(':');
      if (separator > 0) headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
    }
    return headers;
  }

  async function getLocalWriteCredentials(force = false) {
    if (!force) {
      const saved = GM_getValue('localWriteCredentials', null);
      if (saved?.key && saved?.serverID) return saved;
    }

    const base = CONFIG.apiBases[0];
    const root = await atStage('Get Zotero Server ID', () => rawRequest({
      url: `${base}/`,
      headers: { 'Zotero-Allowed-Request': 'true' },
    }));
    const serverID = parseResponseHeaders(root.responseHeaders)['zotero-server-id'];
    if (!serverID) throw new Error('Zotero did not provide a Server ID');

    const authorization = await atStage('Authorize Zotero writes', () => rawRequest({
      method: 'POST',
      url: `${base}/local/authorize`,
      headers: {
        'Content-Type': 'application/json',
        'Zotero-Allowed-Request': 'true',
        'Zotero-Server-ID': serverID,
      },
      data: JSON.stringify({ appName: 'arXiv Zotero Bridge' }),
    }));
    const result = JSON.parse(authorization.responseText || '{}');
    if (!result.key) throw new Error('Zotero write authorization was not granted');
    if (!result.remember) throw new Error('Please choose “Always Allow” in Zotero so the multi-step PDF import can finish');

    const credentials = { key: result.key, serverID };
    GM_setValue('localWriteCredentials', credentials);
    return credentials;
  }

  function md5ArrayBuffer(buffer) {
    const input = new Uint8Array(buffer);
    const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLength);
    padded.set(input);
    padded[input.length] = 0x80;
    const view = new DataView(padded.buffer);
    const bitLength = input.length * 8;
    view.setUint32(paddedLength - 8, bitLength >>> 0, true);
    view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true);

    const shifts = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    const constants = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);
    const rotate = (value, count) => (value << count) | (value >>> (32 - count));
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;

    for (let offset = 0; offset < paddedLength; offset += 64) {
      const words = Array.from({ length: 16 }, (_, i) => view.getUint32(offset + i * 4, true));
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i += 1) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * i) % 16; }
        const previousD = d;
        d = c;
        c = b;
        b = (b + rotate((a + f + constants[i] + words[g]) | 0, shifts[i])) | 0;
        a = previousD;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    }

    return [a0, b0, c0, d0].map((word) => [0, 8, 16, 24]
      .map((shift) => ((word >>> shift) & 0xff).toString(16).padStart(2, '0')).join('')).join('');
  }

  function localWriteHeaders(credentials, extra = {}) {
    return {
      'Zotero-Allowed-Request': 'true',
      'Zotero-Server-ID': credentials.serverID,
      'Zotero-API-Key': credentials.key,
      'Zotero-API-Version': '3',
      ...extra,
    };
  }

  async function downloadPdfToExistingItem(parentItem, arxivId, onProgress) {
    const parentKey = parentItem.key || parentItem.data?.key;
    if (!parentKey) throw new Error('Existing Zotero item has no key');
    const pdfUrl = firstMeta('citation_pdf_url') || `https://arxiv.org/pdf/${arxivId}`;
    const pdfResponse = await atStage('Download arXiv PDF', () => rawRequest({
      url: pdfUrl,
      responseType: 'arraybuffer',
      timeout: 120000,
      onProgress,
    }));
    const pdf = pdfResponse.response;
    // Values returned by GM_xmlhttpRequest may come from another JS realm, where
    // `instanceof ArrayBuffer` is false even though the value is a valid ArrayBuffer.
    if (!pdf || typeof pdf.byteLength !== 'number' || !pdf.byteLength) {
      throw new Error('arXiv returned an empty PDF');
    }
    onProgress?.({ stage: 'importing', loaded: pdf.byteLength, total: pdf.byteLength, lengthComputable: true });

    let credentials = await atStage('Get write permission', () => getLocalWriteCredentials());
    const existingRecords = await getAllPdfAttachmentRecords(parentItem);
    let attachmentKey = null;
    for (const record of existingRecords) {
      if (record.data?.linkMode === 'imported_file' && !(await attachmentHasLocalFile(record))) {
        attachmentKey = record.key || record.data?.key;
        log('Reusing incomplete PDF attachment', attachmentKey);
        break;
      }
    }

    const filename = `${arxivId.replace('/', '_')}.pdf`;
    if (!attachmentKey) {
      const attachment = {
        itemType: 'attachment',
        parentItem: parentKey,
        linkMode: 'imported_file',
        title: 'Full Text PDF',
        accessDate: new Date().toISOString(),
        url: pdfUrl,
        note: '', tags: [], relations: {},
        contentType: 'application/pdf', charset: '', filename,
      };

      const createAttachment = async () => rawRequest({
        method: 'POST',
        url: `${CONFIG.apiBases[0]}/users/0/items`,
        headers: localWriteHeaders(credentials, {
          'Content-Type': 'application/json',
          'Zotero-Write-Token': crypto.randomUUID().replaceAll('-', ''),
        }),
        data: JSON.stringify([attachment]),
      });
      let created;
      try {
        created = await atStage('Create child attachment', createAttachment);
      } catch (error) {
        if (error.status !== 401) throw error;
        credentials = await atStage('Renew write permission', () => getLocalWriteCredentials(true));
        created = await atStage('Create child attachment', createAttachment);
      }
      const result = JSON.parse(created.responseText || '{}');
      const createdKey = result.success?.['0'] || result.success?.[0];
      if (!createdKey) {
        const failure = result.failed?.['0'] || result.failed?.[0] || result;
        const reason = typeof failure === 'string'
          ? failure
          : failure?.message || failure?.error || failure?.code || JSON.stringify(failure);
        throw new Error(`Create child attachment rejected by Zotero: ${reason}`);
      }
      attachmentKey = typeof createdKey === 'string' ? createdKey : createdKey.key;
      if (!attachmentKey) throw new Error(`Zotero returned an invalid attachment key: ${JSON.stringify(createdKey)}`);
      log('Created PDF attachment', { attachmentKey });
    }

    const md5 = md5ArrayBuffer(pdf);
    const fileEndpoint = `${CONFIG.apiBases[0]}/users/0/items/${attachmentKey}/file`;
    const form = new URLSearchParams({ md5, filename, filesize: String(pdf.byteLength), mtime: String(Date.now()) }).toString();
    const authorization = await atStage('Authorize PDF file import', () => rawRequest({
      method: 'POST', url: fileEndpoint,
      headers: localWriteHeaders(credentials, { 'Content-Type': 'application/x-www-form-urlencoded', 'If-None-Match': '*' }),
      data: form,
    }));
    const upload = JSON.parse(authorization.responseText || '{}');
    if (upload.exists) return;
    if (!upload.url || !upload.uploadKey) throw new Error('Zotero did not authorize the local file import');

    const uploadHost = new URL(upload.url).hostname;
    if (!['127.0.0.1', 'localhost', '::1'].includes(uploadHost)) {
      throw new Error('Zotero requested a non-local upload; stopped to protect privacy');
    }
    const encoder = new TextEncoder();
    const prefix = encoder.encode(upload.prefix || '');
    const suffix = encoder.encode(upload.suffix || '');
    const body = new Uint8Array(prefix.length + pdf.byteLength + suffix.length);
    body.set(prefix); body.set(new Uint8Array(pdf), prefix.length); body.set(suffix, prefix.length + pdf.byteLength);
    await atStage('Write PDF file', () => rawRequest({
      method: 'POST',
      url: upload.url,
      headers: localWriteHeaders(credentials, { 'Content-Type': upload.contentType }),
      data: body.buffer,
      timeout: 120000,
    }));
    await atStage('Register PDF file', () => rawRequest({
      method: 'POST', url: fileEndpoint,
      headers: localWriteHeaders(credentials, { 'Content-Type': 'application/x-www-form-urlencoded' }),
      data: `upload=${encodeURIComponent(upload.uploadKey)}`,
    }));
  }

  function createUi() {
    const style = document.createElement('style');
    style.textContent = `
      #arxiv-zotero-bridge {
        margin: .65rem 0 0;
        padding: .65rem 0 .1rem;
        border-top: 1px solid #d7d7d7;
        display: flex;
        align-items: center;
        gap: .5rem;
        flex-wrap: wrap;
        font-size: .86rem;
        line-height: 1.3;
      }
      #arxiv-zotero-bridge::before {
        content: 'Z';
        display: inline-grid;
        place-items: center;
        width: 1.35rem;
        height: 1.35rem;
        flex: 0 0 1.35rem;
        border-radius: 50%;
        color: #fff;
        background: #777;
        font: 700 .76rem/1 Arial, sans-serif;
      }
      #arxiv-zotero-bridge[data-tone='ok']::before { background: #2b7a3d; }
      #arxiv-zotero-bridge[data-tone='warn']::before { background: #a66a00; }
      #arxiv-zotero-bridge .az-status { color: #444; }
      #arxiv-zotero-bridge .az-status.ok { color: #236b34; font-weight: 600; }
      #arxiv-zotero-bridge .az-status.warn { color: #855500; }
      #arxiv-zotero-bridge .az-button {
        display: inline-block;
        border: 1px solid #b31b1b;
        border-radius: 4px;
        padding: .24rem .52rem;
        color: #fff;
        background: #b31b1b;
        cursor: pointer;
        font: inherit;
        font-weight: 600;
        line-height: 1.25;
      }
      #arxiv-zotero-bridge .az-button[hidden] { display: none !important; }
      #arxiv-zotero-bridge .az-button:hover { background: #8f1515; border-color: #8f1515; }
      #arxiv-zotero-bridge .az-button:focus-visible { outline: 2px solid #2767b0; outline-offset: 2px; }
      #arxiv-zotero-bridge .az-button:disabled { cursor: default; opacity: .55; }
      #arxiv-zotero-bridge .az-progress { width: 100%; height: 4px; margin-top: .1rem; accent-color: #b31b1b; }
      #arxiv-zotero-bridge .az-progress[hidden] { display: none !important; }
    `;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'arxiv-zotero-bridge';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');

    const status = document.createElement('span');
    status.className = 'az-status';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'az-button';
    action.hidden = true;
    const progress = document.createElement('progress');
    progress.className = 'az-progress';
    progress.max = 100;
    progress.hidden = true;
    root.append(status, action, progress);

    const accessPaper = document.querySelector('.full-text');
    const target = accessPaper || SELECTORS.insertTargets.map((selector) => document.querySelector(selector)).find(Boolean);
    if (accessPaper) accessPaper.appendChild(root);
    else if (target) target.insertAdjacentElement('afterend', root);
    else document.querySelector('main, #content, body').prepend(root);
    return { root, status, action, progress };
  }

  function renderStatus(ui, state) {
    ui.root.dataset.tone = state.tone || 'neutral';
    ui.status.className = `az-status ${state.tone || ''}`.trim();
    ui.status.textContent = state.text;
    ui.action.hidden = !state.action;
    ui.action.onclick = null;
    if (state.action) {
      ui.action.textContent = state.action.label;
      ui.action.onclick = state.action.onClick;
    }
    ui.progress.hidden = !state.progress;
    if (state.progress) {
      if (Number.isFinite(state.progress.percent)) ui.progress.value = state.progress.percent;
      else ui.progress.removeAttribute('value');
    }
    log('UI state:', state.text);
  }

  async function handleAdd(ui, arxivId) {
    renderStatus(ui, { text: 'Saving metadata to Zotero…' });
    try {
      await addToZotero(arxivId);
      renderStatus(ui, { text: 'Metadata saved · preparing PDF…', tone: 'ok' });

      // Connector saving may return just before the new parent becomes visible
      // through the Local API. Wait only for the parent, then use our observable
      // PDF importer rather than Connector's opaque attachment downloader.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await delay(attempt < 3 ? 350 : 700);
        const match = await findZoteroItemByArxivId(arxivId, getPageTitle());
        if (match.status !== 'found') continue;
        await handleDownloadPdf(ui, match.item, arxivId);
        return;
      }

      renderStatus(ui, {
        text: 'Metadata saved · waiting for Zotero index',
        tone: 'warn',
        action: { label: 'Refresh status', onClick: () => checkZotero(ui, arxivId) },
      });
    } catch (error) {
      console.error('[arXiv Zotero] Save failed:', error);
      renderStatus(ui, {
        text: 'Could not save to Zotero',
        tone: 'warn',
        action: { label: 'Retry', onClick: () => handleAdd(ui, arxivId) },
      });
    }
  }

  async function handleDownloadPdf(ui, item, arxivId) {
    renderStatus(ui, { text: 'Downloading PDF…', progress: { percent: null } });
    try {
      await downloadPdfToExistingItem(item, arxivId, (event) => {
        if (event.stage === 'importing') {
          renderStatus(ui, { text: 'Writing PDF to Zotero…', progress: { percent: 100 } });
          return;
        }
        const loadedMb = (event.loaded / 1048576).toFixed(1);
        if (event.lengthComputable && event.total > 0) {
          const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
          const totalMb = (event.total / 1048576).toFixed(1);
          renderStatus(ui, { text: `Downloading PDF… ${percent}% · ${loadedMb}/${totalMb} MB`, progress: { percent } });
        } else {
          renderStatus(ui, { text: `Downloading PDF… ${loadedMb} MB`, progress: { percent: null } });
        }
      });
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await delay(600);
        const pdfs = await getPdfAttachments(item);
        if (pdfs.length) {
          renderStatus(ui, {
            text: '✓ In Zotero', tone: 'ok',
            action: { label: 'Open in Zotero', onClick: () => openPdfInZotero(pdfs[0]) },
          });
          return;
        }
      }
      renderStatus(ui, {
        text: 'PDF imported · refresh status', tone: 'ok',
        action: { label: 'Refresh status', onClick: () => checkZotero(ui, arxivId) },
      });
    } catch (error) {
      console.error('[arXiv Zotero] PDF recovery failed:', error);
      const detail = String(error?.message || error || 'Unknown error').replace(/\s+/g, ' ').slice(0, 180);
      renderStatus(ui, {
        text: error.message?.includes('Always Allow')
          ? 'Zotero authorization required · choose Always Allow'
          : `PDF import failed · ${detail}`,
        tone: 'warn',
        action: { label: 'Retry', onClick: () => handleDownloadPdf(ui, item, arxivId) },
      });
    }
  }

  async function checkZotero(ui, arxivId) {
    renderStatus(ui, { text: 'Checking Zotero…' });
    log('Canonical arXiv ID:', arxivId);

    try {
      const match = await findZoteroItemByArxivId(arxivId, getPageTitle());
      if (match.status === 'missing') {
        renderStatus(ui, {
          text: 'Not in Zotero',
          action: { label: 'Add to Zotero', onClick: () => handleAdd(ui, arxivId) },
        });
        return;
      }
      if (match.status === 'ambiguous') {
        renderStatus(ui, { text: 'Multiple Zotero matches · not opened', tone: 'warn' });
        return;
      }

      const pdfs = await getPdfAttachments(match.item);
      if (!pdfs.length) {
        renderStatus(ui, {
          text: '✓ In Zotero · No PDF',
          tone: 'ok',
          action: { label: 'Download PDF', onClick: () => handleDownloadPdf(ui, match.item, arxivId) },
        });
        return;
      }
      renderStatus(ui, {
        text: pdfs.length > 1 ? `✓ In Zotero · ${pdfs.length} PDFs` : '✓ In Zotero',
        tone: 'ok',
        action: { label: 'Open in Zotero', onClick: () => openPdfInZotero(pdfs[0]) },
      });
    } catch (error) {
      console.warn('[arXiv Zotero] Query failed:', error);
      if (error.status === 403) {
        renderStatus(ui, { text: 'Zotero local API disabled', tone: 'warn' });
      } else if (error.offline || error.status === 0) {
        const autoStarted = tryAutoLaunchZotero();
        renderStatus(ui, {
          text: autoStarted ? 'Starting Zotero…' : 'Zotero connection unavailable',
          tone: 'warn',
          progress: autoStarted ? { percent: null } : null,
          action: { label: 'Start Zotero', onClick: () => startZotero(ui, arxivId) },
        });
        if (autoStarted) void waitForZoteroStartup(ui, arxivId);
      } else {
        renderStatus(ui, { text: 'Could not query Zotero', tone: 'warn' });
      }
    }
  }

  function main() {
    const arxivId = getArxivId();
    if (!arxivId) return;
    checkZotero(createUi(), arxivId);
  }

  main();
})();
