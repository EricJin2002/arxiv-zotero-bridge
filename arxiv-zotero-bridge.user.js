// ==UserScript==
// @name         arXiv ↔ Zotero Bridge
// @namespace    https://arxiv.org/
// @version      0.7.4
// @description  Show whether an arXiv paper is in local Zotero and open its existing PDF attachment. Adds a Zotero action to Scholar Inbox digest paper cards.
// @author       EricJin2002
// @icon         https://arxiv.org/static/browse/0.3.4/images/icons/apple-touch-icon.png
// @license      MIT
// @homepageURL  https://github.com/EricJin2002/arxiv-zotero-bridge
// @supportURL   https://github.com/EricJin2002/arxiv-zotero-bridge/issues
// @downloadURL  https://raw.githubusercontent.com/EricJin2002/arxiv-zotero-bridge/main/arxiv-zotero-bridge.user.js
// @updateURL    https://raw.githubusercontent.com/EricJin2002/arxiv-zotero-bridge/main/arxiv-zotero-bridge.user.js
// @match        https://arxiv.org/abs/*
// @match        https://www.arxiv.org/abs/*
// @match        https://www.scholar-inbox.com/*
// @match        https://scholar-inbox.com/*
// @match        http://127.0.0.1:23119/connector/ping*
// @match        http://localhost:23119/connector/ping*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_openInTab
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @connect      127.0.0.1
// @connect      localhost
// @connect      arxiv.org
// @connect      scholar-inbox.com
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

  // ---------- Zotero local API ----------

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

  function rawRequest({ method = 'GET', url, headers = {}, data, responseType = 'text', timeout = 30000, onProgress, redirect }) {
    return new Promise((resolve, reject) => {
      let request;
      let settled = false;
      const finish = (error, response) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        if (error) reject(error);
        else resolve(response);
      };
      // A failed extension message may never reach the network layer, so GM's
      // own timeout/onerror callbacks alone cannot guarantee completion.
      const watchdog = setTimeout(() => {
        finish(new Error('Request timed out; the browser or userscript transport did not respond'));
        try { request?.abort(); } catch (_error) { /* already disconnected */ }
      }, timeout);
      try {
        request = GM_xmlhttpRequest({
          method, url, headers, data, responseType, timeout,
          ...(redirect ? { redirect } : {}),
          onprogress(event) {
            if (!settled) onProgress?.({ loaded: event.loaded || 0, total: event.total || 0, lengthComputable: Boolean(event.lengthComputable) });
          },
          onload(response) {
            if (response.status >= 200 && response.status < 400) finish(null, response);
            else finish(Object.assign(new Error(`HTTP ${response.status}: ${response.responseText || 'request failed'}`), { status: response.status }));
          },
          ontimeout: () => finish(new Error('Request timed out')),
          onabort: () => finish(new Error('Request aborted')),
          onerror: (response) => finish(Object.assign(new Error(response?.error || 'Network request failed'), { offline: true })),
        });
      } catch (error) {
        finish(error);
      }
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

  function pickBestCandidates(candidates) {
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

    return pickBestCandidates(candidates);
  }

  function scoreByTextCandidate(item, { title, doi }) {
    const data = item?.data || {};
    if (item.data?.itemType === 'attachment') return 0;
    if (doi && data.DOI && normalizeText(data.DOI) === normalizeText(doi)) return 100;
    if (title && data.title && normalizeText(data.title) === normalizeText(title)) return 60;
    return 0;
  }

  async function findZoteroItemByText({ title, doi }) {
    if (!title && !doi) return { status: 'missing' };
    for (const query of [doi, title].filter(Boolean)) {
      const items = await searchZotero(query, { topOnly: true });
      const candidates = items
        .map((item) => ({ item, score: scoreByTextCandidate(item, { title, doi }) }))
        .filter(({ score }) => score >= 60);
      if (candidates.length) return pickBestCandidates(candidates);
    }
    return { status: 'missing' };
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

  // ---------- arXiv metadata ----------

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

  function arxivMetaFromDom(arxivId) {
    return {
      arxivId,
      title: firstMeta('citation_title', 'dc.title') || getPageTitle(),
      authors: metaContents('citation_author'),
      date: firstMeta('citation_date', 'dc.date'),
      abstract: getAbstract(),
      doi: getDoi(),
      categories: getCategories(),
      pdfUrl: firstMeta('citation_pdf_url') || `https://arxiv.org/pdf/${arxivId}`,
    };
  }

  async function fetchArxivAbsMeta(arxivId) {
    const response = await rawRequest({ url: `https://arxiv.org/abs/${arxivId}`, timeout: 30000 });
    const doc = new DOMParser().parseFromString(response.responseText, 'text/html');
    const metaName = (name) => [...doc.querySelectorAll(`meta[name="${name}"]`)]
      .map((node) => node.getAttribute('content')?.trim() || '')
      .filter(Boolean);
    const title = metaName('citation_title')[0]
      || (doc.querySelector('h1.title')?.textContent || '').replace(/^\s*Title:\s*/i, '').replace(/\s+/g, ' ').trim();
    const authors = metaName('citation_author');
    const date = metaName('citation_date')[0] || metaName('dc.date')[0] || '';
    const abstract = (doc.querySelector('blockquote.abstract, .abstract.mathjax')?.textContent || '')
      .replace(/^\s*Abstract:\s*/i, '').replace(/\s+/g, ' ').trim();
    let doi = '';
    for (const candidate of [...metaName('citation_doi'), ...metaName('dc.identifier'), doc.querySelector('.doi a')?.textContent || '']) {
      const match = candidate.match(/10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i);
      if (match) { doi = match[0].replace(/[.,;]+$/, ''); break; }
    }
    const categoryValues = [...metaName('citation_keywords'), ...metaName('keywords'), doc.querySelector('.primary-subject')?.textContent || ''];
    const categories = [...new Set(categoryValues
      .flatMap((value) => value.split(/[,;]/))
      .map((value) => value.trim())
      .filter(Boolean))];
    if (!title || !authors.length) throw new Error(`arXiv metadata for ${arxivId} is incomplete`);
    return {
      arxivId,
      title,
      authors,
      date,
      abstract,
      doi,
      categories,
      pdfUrl: metaName('citation_pdf_url')[0] || `https://arxiv.org/pdf/${arxivId}`,
    };
  }

  function buildArxivZoteroItem(meta) {
    if (!meta.title || !meta.authors.length) {
      throw new Error('arXiv metadata is incomplete (title or authors missing)');
    }
    return {
      id: `arxiv-${meta.arxivId.replace(/[^a-z0-9]/gi, '-')}`,
      itemType: 'preprint',
      title: meta.title,
      creators: meta.authors.map((name) => ({ creatorType: 'author', name })),
      abstractNote: meta.abstract,
      date: meta.date,
      DOI: meta.doi,
      url: `https://arxiv.org/abs/${meta.arxivId}`,
      repository: 'arXiv',
      archiveID: `arXiv:${meta.arxivId}`,
      libraryCatalog: 'arXiv.org',
      extra: `arXiv:${meta.arxivId}${meta.categories.length ? ` [${meta.categories.join(', ')}]` : ''}`,
      accessDate: 'CURRENT_TIMESTAMP',
      tags: meta.categories.map((tag) => ({ tag })),
      notes: [],
      // PDF is imported in a second, observable step after Zotero creates the
      // parent item. This avoids Connector's opaque asynchronous downloader.
      attachments: [],
    };
  }

  async function saveZoteroItem(item, uri) {
    const sessionID = `arxiv-bridge-${crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`}`;
    await connectorPost('/connector/saveItems', {
      items: [item],
      uri,
      sessionID,
    });
  }

  const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  async function atStage(label, operation) {
    try {
      return await operation();
    } catch (error) {
      throw Object.assign(new Error(`${label}: ${error?.message || error}`), { status: error?.status, offline: error?.offline, cause: error });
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

  // ---------- PDF download & import ----------

  const PDF_UPLOAD = {
    // Tampermonkey 5.5 serializes both Blob and ArrayBuffer POST bodies as
    // binary strings. JSON escaping can expand them beyond Chromium's 64 MiB
    // extension-message limit. Keep small requests below even the worst case.
    inlineLimit: 8 * 1048576,
    chunkSize: 1048576,
    timeout: 120000,
    keyPrefix: 'pdfUpload:',
    hashPrefix: '#arxiv-zotero-upload=',
  };

  function localUploadUrl(value) {
    const url = new URL(value);
    if (!CONFIG.apiBases.some((base) => new URL(base).origin === url.origin)
        || !/^\/api\/local\/uploads\/[a-zA-Z0-9]+$/.test(url.pathname)
        || url.username || url.password || url.search || url.hash) {
      throw new Error('Zotero returned an unexpected local upload address');
    }
    return url;
  }

  function encodeUploadChunk(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
  }

  function decodeUploadChunk(data) {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function waitForUploadState(key, accept, deadline, tab) {
    let listener;
    let timer;
    let onClose;
    const previousOnClose = tab?.onclose;
    const timeoutError = () => new Error('Local PDF transfer timed out; check that Tampermonkey can run on the Zotero transfer tab, then retry');
    const closedError = () => new Error('The Zotero PDF transfer tab was closed; please retry');
    try {
      return await new Promise((resolve, reject) => {
        const check = (state) => {
          try {
            if (tab?.closed) throw closedError();
            if (Date.now() >= deadline) throw timeoutError();
            if (state?.state === 'error') {
              throw Object.assign(new Error(state.message || 'Local PDF transfer failed'), { status: state.status });
            }
            if (state && accept(state)) resolve(state);
          } catch (error) { reject(error); }
        };
        // Resume directly on storage notifications, including in background tabs.
        // Subscribe before reading the cache so an early acknowledgement isn't lost.
        listener = GM_addValueChangeListener(key, (_name, _oldValue, state) => check(state));
        if (tab) {
          onClose = () => reject(closedError());
          tab.onclose = onClose;
        }
        timer = setTimeout(() => reject(timeoutError()), Math.max(0, deadline - Date.now()));
        check(GM_getValue(key, null));
      });
    } finally {
      clearTimeout(timer);
      if (listener !== undefined) GM_removeValueChangeListener(listener);
      if (tab && tab.onclose === onClose) tab.onclose = previousOnClose;
    }
  }

  async function uploadPdfBody({ url, headers, body, onProgress }) {
    const target = localUploadUrl(url);
    if (body.byteLength < PDF_UPLOAD.inlineLimit) {
      await rawRequest({ method: 'POST', url: target.href, headers, data: body.buffer,
        timeout: PDF_UPLOAD.timeout, redirect: 'error' });
      return;
    }

    // A same-origin tab can POST the complete Blob directly to Zotero without
    // CORS changes or passing a large body through the extension messaging port.
    // Only one bounded chunk is kept in private GM storage at a time. Credentials
    // never enter page messages, the DOM, or the tab URL.
    const id = crypto.randomUUID().replaceAll('-', '');
    const key = PDF_UPLOAD.keyPrefix + id;
    const deadline = Date.now() + PDF_UPLOAD.timeout;
    let tab;
    const cleanup = () => {
      try { GM_deleteValue(key); } finally { tab?.close(); }
    };
    window.addEventListener('pagehide', cleanup, { once: true });
    try {
      GM_setValue(key, { state: 'start', url: target.href, headers,
        size: body.byteLength, deadline });
      tab = GM_openInTab(`${target.origin}/connector/ping${PDF_UPLOAD.hashPrefix}${id}`,
        { active: false, setParent: true });
      await waitForUploadState(key, (state) => state.state === 'ready', deadline, tab);
      let index = 0;
      for (let offset = 0; offset < body.byteLength; offset += PDF_UPLOAD.chunkSize) {
        const chunk = body.subarray(offset, offset + PDF_UPLOAD.chunkSize);
        GM_setValue(key, { state: 'chunk', index, data: encodeUploadChunk(chunk) });
        await waitForUploadState(key, (state) => state.state === 'ack' && state.index === index, deadline, tab);
        onProgress?.({ stage: 'transferring', loaded: offset + chunk.byteLength,
          total: body.byteLength, lengthComputable: true });
        index += 1;
      }
      onProgress?.({ stage: 'importing' });
      GM_setValue(key, { state: 'commit' });
      await waitForUploadState(key, (state) => state.state === 'written', deadline, tab);
    } finally {
      window.removeEventListener('pagehide', cleanup);
      cleanup();
    }
  }

  async function runLocalUploadRelay(id) {
    const key = PDF_UPLOAD.keyPrefix + id;
    let request = GM_getValue(key, null);
    // GM_setValue updates another tab asynchronously. Allow its initial value
    // to arrive if the new tab starts before the storage notification does.
    if (!request) {
      try {
        request = await waitForUploadState(key, (state) => state.state === 'start',
          Date.now() + Math.min(10000, PDF_UPLOAD.timeout));
      } catch (_error) {
        return;
      }
    }
    // Opening /connector/ping, or forging its hash from another website, must
    // never authorize a transfer. A live private request is required as well.
    if (request?.state !== 'start' || !Number.isFinite(request.deadline)
        || request.deadline <= Date.now() || request.deadline > Date.now() + PDF_UPLOAD.timeout
        || !Number.isSafeInteger(request.size) || request.size <= 0) return;
    try {
      const target = localUploadUrl(request.url);
      if (target.origin !== location.origin) throw new Error('PDF transfer origin mismatch');
      document.title = 'Importing PDF into Zotero';
      document.body.textContent = 'Importing PDF into Zotero… This tab closes automatically when the transfer finishes.';
      const chunks = [];
      let loaded = 0;
      let index = 0;
      GM_setValue(key, { state: 'ready' });
      while (loaded < request.size) {
        const chunk = await waitForUploadState(key, (state) => state.state === 'chunk', request.deadline);
        if (chunk.index !== index || typeof chunk.data !== 'string'
            || chunk.data.length > Math.ceil(PDF_UPLOAD.chunkSize / 3) * 4) {
          throw new Error('Invalid PDF transfer chunk');
        }
        const bytes = decodeUploadChunk(chunk.data);
        if (bytes.byteLength !== Math.min(PDF_UPLOAD.chunkSize, request.size - loaded)) {
          throw new Error('Incomplete PDF transfer chunk');
        }
        chunks.push(bytes);
        loaded += bytes.byteLength;
        GM_setValue(key, { state: 'ack', index });
        index += 1;
      }
      await waitForUploadState(key, (state) => state.state === 'commit', request.deadline);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1, request.deadline - Date.now()));
      try {
        const response = await fetch(target.href, {
          method: 'POST', headers: request.headers,
          body: new Blob(chunks, { type: request.headers['Content-Type'] }),
          credentials: 'omit', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok) {
          throw Object.assign(new Error(`Zotero file upload HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`),
            { status: response.status });
        }
        if (Date.now() < request.deadline && GM_getValue(key, null)) {
          GM_setValue(key, { state: 'written' });
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      if (Date.now() < request.deadline && GM_getValue(key, null)) {
        GM_setValue(key, { state: 'error', message: error?.message || 'Local PDF transfer failed', status: error?.status });
      }
    } finally {
      // Also clean up if the source page navigates away and cannot close us.
      setTimeout(() => {
        GM_deleteValue(key);
        window.close();
      }, Math.max(1000, request.deadline - Date.now() + 1000));
    }
  }

  async function fetchPdfBytes(pdfUrl, onProgress) {
    let host = '';
    try { host = new URL(pdfUrl).hostname; } catch (_error) { /* not a URL */ }
    let buffer;
    if (SIB.hosts.has(host)) {
      // Same-origin downloads go through the page context so session cookies are sent.
      buffer = await atStage('Download PDF', () => sibSameOriginDownload(pdfUrl, onProgress));
    } else {
      const response = await atStage('Download PDF', () => rawRequest({
        url: pdfUrl,
        responseType: 'arraybuffer',
        timeout: 120000,
        onProgress,
      }));
      buffer = response.response;
    }
    // Values returned by GM_xmlhttpRequest may come from another JS realm, where
    // `instanceof ArrayBuffer` is false even though the value is a valid ArrayBuffer.
    if (!buffer || typeof buffer.byteLength !== 'number' || !buffer.byteLength) {
      throw new Error('Server returned an empty PDF');
    }
    return buffer;
  }

  async function downloadPdfToExistingItem(parentItem, { pdfUrl, filename, onProgress }) {
    const parentKey = parentItem.key || parentItem.data?.key;
    if (!parentKey) throw new Error('Existing Zotero item has no key');
    const pdf = await fetchPdfBytes(pdfUrl, onProgress);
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

    localUploadUrl(upload.url);
    const encoder = new TextEncoder();
    const prefix = encoder.encode(upload.prefix || '');
    const suffix = encoder.encode(upload.suffix || '');
    const body = new Uint8Array(prefix.length + pdf.byteLength + suffix.length);
    body.set(prefix); body.set(new Uint8Array(pdf), prefix.length); body.set(suffix, prefix.length + pdf.byteLength);
    await atStage('Write PDF file', () => uploadPdfBody({
      url: upload.url,
      headers: localWriteHeaders(credentials, { 'Content-Type': upload.contentType }),
      body, onProgress,
    }));
    await atStage('Register PDF file', () => rawRequest({
      method: 'POST', url: fileEndpoint,
      headers: localWriteHeaders(credentials, { 'Content-Type': 'application/x-www-form-urlencoded' }),
      data: `upload=${encodeURIComponent(upload.uploadKey)}`,
    }));
  }

  // ---------- arXiv page UI ----------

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
      await saveZoteroItem(buildArxivZoteroItem(arxivMetaFromDom(arxivId)), `https://arxiv.org/abs/${arxivId}`);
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
      await downloadPdfToExistingItem(item, {
        pdfUrl: firstMeta('citation_pdf_url') || `https://arxiv.org/pdf/${arxivId}`,
        filename: `${arxivId.replace('/', '_')}.pdf`,
        onProgress: (event) => {
          if (event.stage === 'importing') {
            renderStatus(ui, { text: 'Writing PDF to Zotero…', progress: { percent: null } });
            return;
          }
          if (event.stage === 'transferring') {
            const percent = Math.round(event.loaded / event.total * 100);
            renderStatus(ui, { text: `Transferring PDF to Zotero… ${percent}%`, progress: { percent } });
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
        },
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

  // ---------- Scholar Inbox digest integration ----------
  //
  // On scholar-inbox.com/digest the "Relevant Papers" list renders one card per
  // paper. Each card has a vertical options bar (aria-label="paper menu") on
  // its right side. This module appends one extra option — a Zotero button —
  // to every rendered card.
  //
  // Button states (red "Z" badge with a status dot):
  //   unknown : click → check Zotero
  //   missing : red dot, click → add to Zotero (metadata + PDF when possible)
  //   nopdf   : amber dot, click → import the PDF into the existing item
  //   ok      : green dot, click → open the existing PDF in Zotero

  const SIB = {
    hosts: new Set(['scholar-inbox.com', 'www.scholar-inbox.com']),
    digestPath: '/digest',
    menuSelector: '[aria-label="paper menu"]',
    wrapperAttr: 'data-lazy-paper-digest-index',
    headingText: 'Relevant Papers',
    pdfCacheBase: 'https://www.scholar-inbox.com/papers/',
    maxDigestPages: 40,
    preprintSources: new Set(['arxiv', 'biorxiv', 'medrxiv', 'chemrxiv']),
  };

  const sib = {
    observer: null,
    watcherTimer: 0,
    stylesInjected: false,
    rows: [],
    titleMapCache: null,
    pageMeta: null,
    pagesFetched: 0,
    rowsInFlight: null,
    rowsDateKey: '',
    rowsGen: 0,
    indexAligned: null,
    cards: new Map(),
    itemsByEl: new Map(), // injected item element -> entry
    state: new Map(),
    lastInfo: new Map(),
    busy: new Set(),
    autoQueue: new Set(),
    autoAttempts: new Map(),
    autoRunning: false,
    autoCheckPausedUntil: 0,
    progressEl: null,
  };

  // Short labels: the options column is narrow, and the app's own
  // overflow logic reacts to label width, so keep these compact.
  // Descriptive text goes to aria-label instead.
  const SIB_STATE_LABELS = {
    unknown: 'Zotero',
    busy: 'Zotero…',
    missing: 'Add',
    nopdf: 'No PDF',
    ok: 'In Zotero',
  };

  const SIB_STATE_ARIA = {
    unknown: 'Zotero: check status',
    busy: 'Zotero: working…',
    missing: 'Not in Zotero — click to add',
    nopdf: 'In Zotero without PDF — click to download PDF',
    ok: 'In Zotero — click to open PDF',
  };

  // The circular Z badge, colored by state via CSS `color` + currentColor.
  function sibMakeBadge() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('azb-badge');
    const circle = document.createElementNS(NS, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '11');
    circle.setAttribute('fill', 'currentColor');
    const label = document.createElementNS(NS, 'text');
    label.setAttribute('x', '12');
    label.setAttribute('y', '16.3');
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-family', 'Arial, Helvetica, sans-serif');
    label.setAttribute('font-size', '12.5');
    label.setAttribute('font-weight', '700');
    label.setAttribute('fill', '#fff');
    label.textContent = 'Z';
    svg.append(circle, label);
    return svg;
  }

  // The app follows the system theme by default and can be overridden in
  // localStorage (set by the page's inline script before React mounts).
  function sibThemeColors() {
    let dark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    try {
      const mode = localStorage.getItem('scholar-inbox-theme-mode');
      if (mode === 'dark') dark = true;
      else if (mode === 'light') dark = false;
    } catch (_error) { /* storage unavailable */ }
    return dark
      ? { green: '#6cc585', red: '#e2695c', neutral: '#9a938b' }
      : { green: '#1f7a3a', red: '#b31b1b', neutral: '#6f6a64' };
  }

  const SIB_STYLE_ID = 'azb-sib-style';

  function sibEnsureStyles() {
    if (sib.stylesInjected || document.getElementById(SIB_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = SIB_STYLE_ID;
    style.textContent = `
      /* Zotero row inside the card options bar. The row itself is a clone
         of the app's NavigationItemButton (same MUI + emotion classes), so
         only the badge, the state colors, and the busy state need CSS. */
      [data-azb='1'] { --azb-green: #1f7a3a; --azb-red: #b31b1b; --azb-neutral: #6f6a64; }
      [data-azb='1'] .azb-badge {
        width: 26px;
        height: 26px;
        display: block;
        color: var(--azb-neutral);
        transition: color .15s ease;
      }
      [data-azb='1'][data-state='ok'] .azb-badge,
      [data-azb='1'][data-state='nopdf'] .azb-badge { color: var(--azb-green); }
      [data-azb='1'][data-state='missing'] .azb-badge { color: var(--azb-red); }
      /* The label deliberately does NOT use the .MuiListItemText-primary
         class: the app's menu overflow probe (Vo) hides ALL menu text when
         any .MuiListItemText-primary overflows, so our label must stay
         outside that selector. Styling mirrors the app's label. */
      [data-azb='1'] .azb-label {
        font-size: 0.875rem;
        line-height: 1.43;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--azb-neutral);
        transition: color .15s ease;
      }
      [data-azb='1'][data-state='ok'] .azb-label,
      [data-azb='1'][data-state='nopdf'] .azb-label { color: var(--azb-green) !important; }
      [data-azb='1'][data-state='missing'] .azb-label { color: var(--azb-red) !important; }
      [data-azb='1'][data-state='busy'] { opacity: .65; }
      [data-azb='1'][data-state='busy'] .MuiListItemButton-root { cursor: progress; }
      /* Minimal fallback layout if the app markup ever changes. */
      .azb-fallback-item { display: flex; align-items: center; width: 100%; }
      .azb-fallback-btn {
        display: flex;
        align-items: center;
        width: 100%;
        height: 48px;
        padding: 8px;
        border: 0;
        border-radius: 0;
        background: transparent;
        cursor: pointer;
        color: inherit;
        font: inherit;
        text-align: left;
        -webkit-tap-highlight-color: transparent;
      }
      .azb-fallback-btn:focus-visible { outline: 2px solid #4a90d9; outline-offset: -2px; }
      #azb-toast-wrap {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483000;
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-width: min(380px, calc(100vw - 32px));
      }
      .azb-toast {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 10px;
        background: #26221f;
        color: #f5f1ea;
        font-family: Inter, system-ui, -apple-system, 'Segoe UI', sans-serif;
        font-size: 13px;
        font-weight: 500;
        line-height: 1.4;
        box-shadow: 0 6px 24px rgba(0, 0, 0, .28);
        border: 1px solid rgba(255, 255, 255, .08);
        border-left-width: 3px;
        animation: azb-toast-in .18s ease-out;
      }
      .azb-toast-info { border-left-color: #4a90d9; }
      .azb-toast-ok { border-left-color: #3f9e58; }
      .azb-toast-warn { border-left-color: #d99a2b; }
      .azb-toast-progress { border-left-color: #b31b1b; }
      .azb-toast-out { opacity: 0; transform: translateY(6px); transition: opacity .25s, transform .25s; }
      .azb-toast-text { flex: 1; }
      .azb-toast-action {
        border: 0;
        border-radius: 6px;
        padding: 6px 10px;
        background: #b31b1b;
        color: #fff;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .azb-toast-action:hover { background: #8f1515; }
      .azb-toast-close {
        border: 0;
        background: transparent;
        color: rgba(245, 241, 234, .6);
        font-size: 12px;
        cursor: pointer;
        padding: 2px 4px;
      }
      .azb-toast-close:hover { color: #fff; }
      .azb-toast-bar {
        flex: 0 0 100%;
        height: 4px;
        border-radius: 2px;
        background: rgba(255, 255, 255, .15);
        overflow: hidden;
      }
      .azb-toast-bar-fill { height: 100%; background: #b31b1b; transition: width .2s; }
      @keyframes azb-toast-in { from { opacity: 0; transform: translateY(8px); } }
    `;
    document.head.appendChild(style);
    sib.stylesInjected = true;
  }

  function sibWatchPathname() {
    if (!SIB.hosts.has(location.hostname)) return;
    const toggle = () => {
      if (location.pathname === SIB.digestPath) sibStartDigest();
      else sibStopObserver();
    };
    toggle();
    sib.watcherTimer = setInterval(toggle, 800);
  }

  function sibStopObserver() {
    if (sib.observer) {
      sib.observer.disconnect();
      sib.observer = null;
    }
  }

  function sibStartDigest() {
    sibEnsureStyles();
    if (!sib.observer) {
      sib.observer = new MutationObserver(() => sibProcessCardsDebounced());
      sib.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    sibProcessCards();
  }

  let sibProcessTimer = 0;

  function sibProcessCardsDebounced() {
    if (sibProcessTimer) return;
    sibProcessTimer = setTimeout(() => {
      sibProcessTimer = 0;
      sibProcessCards();
    }, 120);
  }

  function sibCollectCards() {
    const out = [];
    const seen = new Set();
    const push = (cardRoot, menu, index) => {
      if (!menu || seen.has(menu)) return;
      seen.add(menu);
      out.push({ cardRoot, menu, index });
    };

    const wrappers = document.querySelectorAll(`[${SIB.wrapperAttr}]`);
    if (wrappers.length) {
      for (const wrapper of wrappers) {
        const menu = wrapper.querySelector(SIB.menuSelector);
        if (!menu) continue;
        const cardRoot = menu.closest('div[id^="paper-"]') || wrapper;
        push(cardRoot, menu, Number.parseInt(wrapper.getAttribute(SIB.wrapperAttr), 10));
      }
      return out;
    }

    // Fallback if the app renames the wrapper attribute: scope to the section
    // after the "Relevant Papers" heading.
    const heading = [...document.querySelectorAll('.MuiTypography-root')]
      .find((el) => el.textContent?.trim() === SIB.headingText);
    if (!heading || !heading.parentElement) return out;
    for (const menu of heading.parentElement.querySelectorAll(SIB.menuSelector)) {
      if (!(heading.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      push(menu.closest('div[id^="paper-"]') || menu, menu, Number.NaN);
    }
    return out;
  }

  function sibProcessCards() {
    if (location.pathname !== SIB.digestPath) return;
    for (const { cardRoot, menu, index } of sibCollectCards()) {
      const existing = menu.querySelector('[data-azb="1"]');
      if (!existing) {
        sibInjectButton(cardRoot, menu, index);
        continue;
      }
      const entry = sib.itemsByEl.get(existing);
      if (!entry) continue;
      const fp = sibPaperFingerprint(cardRoot);
      if (entry.fp === fp && entry.index === index) continue;
      // The paper on this card changed (digest flip / list reorder):
      // drop the stale state and re-check against the new paper.
      const oldKey = entry.key;
      sib.cards.delete(oldKey);
      sib.state.delete(oldKey);
      sib.lastInfo.delete(oldKey);
      entry.fp = fp;
      entry.index = index;
      entry.key = sibCardKey(cardRoot, fp);
      sib.cards.set(entry.key, entry);
      log('SIB card paper changed — rechecking', entry.key);
      sibApplyState(entry, 'unknown');
      sibQueueAutoCheck(entry);
    }
  }

  // The card DOM id (paper-<i>-…) is stable across digest flips, so the
  // key must also carry a fingerprint of the paper actually on the card.
  // When the digest changes, the fingerprint changes, the state maps
  // miss, and the card is re-checked against the new paper.
  function sibPaperFingerprint(cardRoot) {
    const dom = sibDomData(cardRoot);
    return `${normalizeText(dom.title)}|${normalizeText(dom.url || '')}`;
  }

  function sibCardKey(cardRoot, fp) {
    if (cardRoot.id) return `${cardRoot.id}#${fp}`;
    return `t:${fp}`;
  }

  // The "More" overflow row exists in two shapes: mobile wraps an
  // <button aria-label="more options">, desktop uses a NavigationItemButton
  // with the "apps" icon. Locate its ListItem wrapper either way.
  function sibOverflowItem(menu) {
    const byLabel = menu.querySelector('[aria-label="more options"]');
    if (byLabel) return byLabel.closest('.MuiListItem-root');
    return Array.from(menu.children).find((child) => {
      const icon = child.querySelector('.MuiIcon-root, .MaterialIcons, .MaterialSymbolsOutlined');
      return Boolean(icon && icon.textContent.trim() === 'apps');
    }) || null;
  }

  // Builds the Zotero row as a clone of one of the app's own menu items
  // (NavigationItemButton: icon on the left, label on the right), so it
  // inherits exactly the same MUI + emotion classes and layout as
  // Bookmark / arXiv / PDF & Co. Only the icon and the label text are
  // swapped, and the colors follow the Zotero state.
  function sibInjectButton(cardRoot, menu, index) {
    const proto = Array.from(menu.children)
      .find((node) => node.querySelector && node.querySelector('.MuiListItemText-primary'))
      || Array.from(menu.children)
        .find((node) => /MuiListItem-root/.test(node.className || ''))
      || menu.firstElementChild;

    let item;
    let btn;
    let textEl;

    if (proto) {
      item = proto.cloneNode(true);
      btn = item.querySelector('.MuiListItemButton-root') || item.querySelector('a, button') || item;
      if (btn.tagName === 'A') {
        btn.removeAttribute('href');
        btn.removeAttribute('target');
        btn.removeAttribute('rel');
      }
      const icon = btn.querySelector('.MuiIcon-root, .MuiSvgIcon-root, .MaterialIcons, .MaterialSymbolsOutlined');
      if (icon) icon.replaceWith(sibMakeBadge());
      textEl = btn.querySelector('.MuiListItemText-primary');
      if (textEl) {
        // Drop the probed class (see .azb-label CSS note) and the app's
        // emotion styles; our own CSS fully styles the label.
        textEl.className = 'azb-label';
      } else {
        const textRoot = document.createElement('span');
        textRoot.className = 'MuiListItemText-root';
        textRoot.style.flex = '1';
        textRoot.style.overflow = 'hidden';
        textEl = document.createElement('span');
        textEl.className = 'azb-label';
        textRoot.appendChild(textEl);
        btn.appendChild(textRoot);
      }
    } else {
      // Fallback if the app markup ever changes beyond recognition.
      item = document.createElement('div');
      item.className = 'MuiListItem-root azb-fallback-item';
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'MuiButtonBase-root MuiListItemButton-root azb-fallback-btn';
      const iconBox = document.createElement('span');
      iconBox.className = 'MuiListItemIcon-root';
      iconBox.style.cssText = 'display:flex;align-items:center;justify-content:center;min-width:45px;';
      iconBox.appendChild(sibMakeBadge());
      const textRoot = document.createElement('span');
      textRoot.className = 'MuiListItemText-root';
      textRoot.style.cssText = 'flex:1;overflow:hidden;';
      textEl = document.createElement('span');
      textEl.className = 'azb-label';
      textRoot.appendChild(textEl);
      btn.append(iconBox, textRoot);
      item.appendChild(btn);
    }

    const colors = sibThemeColors();
    item.setAttribute('data-azb', '1');
    item.style.setProperty('--azb-green', colors.green);
    item.style.setProperty('--azb-red', colors.red);
    item.style.setProperty('--azb-neutral', colors.neutral);

    const overflowItem = sibOverflowItem(menu);
    if (overflowItem && overflowItem.parentNode === menu && !overflowItem.contains(item)) menu.insertBefore(item, overflowItem);
    else menu.appendChild(item);

    const fp = sibPaperFingerprint(cardRoot);
    const key = sibCardKey(cardRoot, fp);
    const entry = { cardRoot, menu, item, btn, textEl, index, key, fp };
    sib.cards.set(key, entry);
    sib.itemsByEl.set(item, entry);
    sibApplyState(entry, sib.state.get(key) ?? 'unknown');
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void sibHandleClick(entry);
    });
    sibQueueAutoCheck(entry);
    log('SIB injected Zotero row', key);
  }

  function sibApplyState(entry, state) {
    entry.item.dataset.state = state;
    const label = SIB_STATE_LABELS[state] || 'Zotero';
    if (entry.textEl) entry.textEl.textContent = label;
    entry.btn.setAttribute('aria-label', SIB_STATE_ARIA[state] || label);
  }

  function sibSetState(entry, state, info) {
    sib.state.set(entry.key, state);
    if (info) sib.lastInfo.set(entry.key, info);
    sibApplyState(entry, state);
    log('SIB state', entry.key, state);
  }

  // ---------- Scholar Inbox paper data ----------

  function sibDomData(cardRoot) {
    const titleEl = cardRoot.querySelector('h3');
    const title = titleEl ? titleEl.textContent.replace(/\s+/g, ' ').trim() : '';
    const href = titleEl?.querySelector('a')?.href || '';
    let arxivId = href ? getArxivId(href) : null;
    if (!arxivId) {
      for (const anchor of cardRoot.querySelectorAll('a[href*="arxiv.org/abs/"], a[href*="arxiv.org/pdf/"]')) {
        arxivId = getArxivId(anchor.href);
        if (arxivId) break;
      }
    }
    return { title, url: href, arxivId };
  }

  function sibFormatDigestDate(value) {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(date.getUTCDate()).padStart(2, '0');
    return `${mm}-${dd}-${date.getUTCFullYear()}`;
  }

  const SIB_MONTHS = {
    JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
    JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
  };

  // The "Select date range" button in the digest header is the app's
  // source of truth for which digest is on screen. Its text is either
  // "20 AUG 2026" (single date) or "19 AUG 2026–20 AUG 2026" (custom
  // range). We re-encode it in the exact parameter format the app's own
  // prev/next handlers use: date=MM-DD-YYYY or from=&to=.
  function sibDigestDateKey() {
    try {
      const btn = document.querySelector('button[aria-label="Select date range"]');
      if (!btn) return '';
      const dates = [];
      for (const m of (btn.textContent || '').matchAll(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/g)) {
        const mm = SIB_MONTHS[m[2].toUpperCase()];
        if (!mm) return '';
        dates.push(`${mm}-${String(Number(m[1])).padStart(2, '0')}-${m[3]}`);
      }
      if (dates.length === 1) return `date=${dates[0]}`;
      if (dates.length === 2) return `from=${dates[0]}&to=${dates[1]}`;
      return '';
    } catch (_error) {
      return '';
    }
  }

  // Called before every rows fetch. When the visible digest changes
  // (Previous/Next Digest click, date picker), the cached rows are
  // invalidated; a stale in-flight response is dropped via the
  // generation counter.
  function sibSyncDigestDate() {
    const key = sibDigestDateKey();
    if (key === sib.rowsDateKey) return;
    sib.rowsDateKey = key;
    sib.rowsGen += 1;
    if (sib.rows.length || sib.pagesFetched) {
      log('SIB digest changed — refetching rows', key || '(current)');
      sib.rows = [];
      sib.rowsInFlight = null;
      sib.titleMapCache = null;
      sib.pageMeta = null;
      sib.pagesFetched = 0;
      sib.indexAligned = null;
    }
  }

  function sibDigestPagePath(page) {
    const params = new URLSearchParams();
    params.set('p', String(page));
    if (sib.rowsDateKey) {
      for (const [name, value] of new URLSearchParams(sib.rowsDateKey)) params.set(name, value);
    }
    return `/?${params.toString()}`;
  }

  function sibDigestMeta(data) {
    return {
      custom: Boolean(data.custom_digest_range),
      from: sibFormatDigestDate(data.from_date),
      to: sibFormatDigestDate(data.to_date),
      date: sibFormatDigestDate(data.current_digest_date),
      hasMore: Boolean(data.has_more_papers_in_digest),
    };
  }

  function sibFetchJson(path) {
    // Same-origin request from the page context so the session cookie is sent.
    return fetch(path, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      redirect: 'follow',
    }).then((response) => {
      if (!response.ok) {
        const error = new Error(`Scholar Inbox HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return response.json();
    });
  }

  function sibRowTitleKey(row) {
    return row?.title ? `t:${normalizeText(row.title)}` : '';
  }

  function sibTitleMap() {
    if (!sib.titleMapCache) {
      sib.titleMapCache = new Map();
      for (const row of sib.rows) {
        const key = sibRowTitleKey(row);
        if (key && !sib.titleMapCache.has(key)) sib.titleMapCache.set(key, row);
      }
    }
    return sib.titleMapCache;
  }

  function sibVerifyIndexAlignment() {
    const firstEntry = [...sib.cards.values()].find((entry) => entry.index === 0);
    if (!firstEntry || !sib.rows.length) {
      sib.indexAligned = false;
      return;
    }
    const domTitle = sibDomData(firstEntry.cardRoot).title;
    sib.indexAligned = Boolean(domTitle) && normalizeText(domTitle) === normalizeText(sib.rows[0]?.title);
  }

  async function sibEnsureRows() {
    sibSyncDigestDate();
    if (!sib.rowsInFlight) {
      const gen = sib.rowsGen;
      sib.rowsInFlight = sibFetchJson(sibDigestPagePath(0))
        .then((data) => {
          if (gen !== sib.rowsGen) return []; // digest changed while in flight
          sib.rows = Array.isArray(data.digest_df) ? data.digest_df : [];
          sib.titleMapCache = null;
          sib.pageMeta = sibDigestMeta(data);
          sib.pagesFetched = 1;
          log('SIB loaded digest page 0,', sib.rows.length, 'papers');
          return sib.rows;
        })
        .catch((error) => {
          log('SIB digest data fetch failed:', error);
          return [];
        })
        .finally(() => {
          if (gen === sib.rowsGen) sib.rowsInFlight = null;
          sibRetestUnknownCards();
        });
    }
    return sib.rowsInFlight;
  }

  async function sibEnsureRow(index, cardRoot) {
    await sibEnsureRows();
    const domTitle = sibDomData(cardRoot).title;
    if (Number.isNaN(index) || index < 0) return sibTitleMap().get(`t:${normalizeText(domTitle)}`) || null;
    let guard = 0;
    while (
      index >= sib.rows.length
      && sib.rows.length > 0
      && sib.pageMeta?.hasMore !== false
      && sib.pagesFetched < SIB.maxDigestPages
      && guard < 60
    ) {
      guard += 1;
      try {
        const data = await sibFetchJson(sibDigestPagePath(sib.pagesFetched));
        const batch = Array.isArray(data.digest_df) ? data.digest_df : [];
        sib.rows = sib.rows.concat(batch);
        sib.titleMapCache = null;
        const meta = sibDigestMeta(data);
        sib.pageMeta = { ...sib.pageMeta, ...meta, from: meta.from || sib.pageMeta?.from || '', to: meta.to || sib.pageMeta?.to || '' };
        sib.pagesFetched += 1;
        if (!batch.length) break;
      } catch (error) {
        log('SIB digest page fetch failed:', error);
        break;
      }
    }
    if (index < sib.rows.length && sib.rows.length > 0) {
      if (sib.indexAligned === null) sibVerifyIndexAlignment();
      if (sib.indexAligned) return sib.rows[index];
    }
    return sibTitleMap().get(`t:${normalizeText(domTitle)}`) || null;
  }

  async function sibResolvePaper(entry) {
    const dom = sibDomData(entry.cardRoot);
    const row = await sibEnsureRow(entry.index, entry.cardRoot);
    const paper = {
      paperId: row?.paper_id ?? null,
      title: row?.title || dom.title,
      authors: typeof row?.authors === 'string' ? row.authors.split(',').map((value) => value.trim()).filter(Boolean) : [],
      abstract: row?.abstract || '',
      date: row?.date || row?.publication_date || row?.pub_date || row?.year || '',
      doi: row?.doi || row?.DOI || null,
      source: row?.source || '',
      url: row?.url || dom.url || '',
      arxivId: row?.arxiv_id || dom.arxivId || null,
      arxivesDoi: row?.arxives_doi || null,
      paperSourceId: row?.paper_source_id ?? null,
      venue: row?.venue || row?.journal || null,
      cachedPdf: Boolean(row?.is_cached && row?.cache_file_name),
      cacheFileName: row?.cache_file_name || null,
      pdfUrl: null,
    };
    if (!paper.arxivId && paper.url) paper.arxivId = getArxivId(paper.url);
    if (paper.arxivId) {
      paper.pdfUrl = `https://arxiv.org/pdf/${paper.arxivId}`;
    } else if (paper.cachedPdf) {
      paper.pdfUrl = `${SIB.pdfCacheBase}${encodeURIComponent(paper.cacheFileName)}`;
    } else if (paper.url && (/\.(pdf)(?:[?#]|$)/i.test(paper.url) || /\/pdf\/[^\s/]+$/i.test(paper.url))) {
      paper.pdfUrl = paper.url;
    }
    if (!paper.title) return null;
    return paper;
  }

  // ---------- Scholar Inbox Zotero actions ----------

  async function buildSibZoteroItem(paper) {
    if (paper.arxivId) {
      try {
        return buildArxivZoteroItem(await fetchArxivAbsMeta(paper.arxivId));
      } catch (error) {
        log('SIB arXiv metadata fetch failed, falling back to page data:', error?.message);
      }
    }
    if (!paper.title) throw new Error('Paper title is missing');
    const authors = paper.authors.length ? paper.authors : ['Unknown'];
    const source = String(paper.source || '').toLowerCase();
    const isArxiv = Boolean(paper.arxivId);
    const isPreprint = isArxiv || SIB.preprintSources.has(source) || Boolean(paper.arxivesDoi);
    let preprintUrl = paper.url;
    if (paper.arxivesDoi && source === 'biorxiv') preprintUrl = `https://www.biorxiv.org/content/${paper.arxivesDoi}`;
    else if (paper.arxivesDoi && source === 'medrxiv') preprintUrl = `https://www.medrxiv.org/content/${paper.arxivesDoi}`;
    else if (paper.arxivesDoi && source === 'chemrxiv') preprintUrl = `https://chemrxiv.org/engage/chemrxiv/article-details/${paper.paperSourceId || paper.arxivesDoi}`;

    const item = {
      id: `sib-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      itemType: isPreprint ? 'preprint' : 'journalArticle',
      title: paper.title,
      creators: authors.map((name) => ({ creatorType: 'author', name })),
      abstractNote: paper.abstract || '',
      date: paper.date || '',
      url: isArxiv ? `https://arxiv.org/abs/${paper.arxivId}` : (isPreprint ? (preprintUrl || paper.url) : (paper.url || '')),
      accessDate: 'CURRENT_TIMESTAMP',
      tags: [],
      notes: [],
      attachments: [],
    };
    if (paper.doi) item.DOI = paper.doi;
    if (isArxiv) {
      item.repository = 'arXiv';
      item.archiveID = `arXiv:${paper.arxivId}`;
      item.libraryCatalog = 'arXiv.org';
      item.extra = `arXiv:${paper.arxivId}`;
    } else if (isPreprint && paper.arxivesDoi) {
      item.repository = source || 'Preprint';
      item.archiveID = `${item.repository}:${paper.arxivesDoi}`;
      item.libraryCatalog = item.repository;
    } else if (paper.venue) {
      item.publicationTitle = paper.venue;
    }
    return item;
  }

  function sibPdfFilename(paper) {
    if (paper.arxivId) return `${paper.arxivId.replace('/', '_')}.pdf`;
    const base = (paper.title || 'paper').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'paper';
    return `${base}.pdf`;
  }

  async function sibAddToZotero(entry, paper) {
    sibProgressToast('Saving metadata to Zotero…');
    const item = await buildSibZoteroItem(paper);
    await saveZoteroItem(item, paper.url || location.href);
    sibProgressToast('Metadata saved · preparing PDF…', true);

    let match = null;
    for (let attempt = 0; attempt < 10 && !match; attempt += 1) {
      await delay(attempt < 3 ? 350 : 700);
      const found = paper.arxivId
        ? await findZoteroItemByArxivId(paper.arxivId, paper.title)
        : await findZoteroItemByText({ title: paper.title, doi: paper.doi });
      if (found.status === 'found') match = found;
    }
    if (!match) {
      sibRemoveProgressToast();
      sibToast('Metadata saved · waiting for Zotero index', 'warn', 8000);
      return;
    }

    sib.lastInfo.set(entry.key, { item: match.item, pdfs: [], paper });
    if (paper.pdfUrl) {
      await sibImportPdf(entry, paper, match.item);
    } else {
      const pdfs = await getPdfAttachments(match.item);
      sib.lastInfo.set(entry.key, { item: match.item, pdfs, paper });
      sib.state.set(entry.key, pdfs.length ? 'ok' : 'nopdf');
      sibApplyState(entry, sib.state.get(entry.key));
      sibRemoveProgressToast();
      sibToast(pdfs.length ? '✓ In Zotero' : 'Saved to Zotero (no PDF link found)', pdfs.length ? 'ok' : 'info');
    }
  }

  async function sibImportPdf(entry, paper, item) {
    let parent = item || sib.lastInfo.get(entry.key)?.item;
    if (!parent) {
      const match = paper.arxivId
        ? await findZoteroItemByArxivId(paper.arxivId, paper.title)
        : await findZoteroItemByText({ title: paper.title, doi: paper.doi });
      if (match.status !== 'found') throw new Error('Zotero item not found');
      parent = match.item;
    }
    if (!paper.pdfUrl) throw new Error('No PDF URL available for this paper');

    sibProgressToast('Downloading PDF…');
    try {
      await downloadPdfToExistingItem(parent, {
        pdfUrl: paper.pdfUrl,
        filename: sibPdfFilename(paper),
        onProgress: (event) => {
          if (event.stage === 'importing') {
            sibProgressToast('Writing PDF to Zotero…');
            return;
          }
          if (event.stage === 'transferring') {
            const percent = Math.round(event.loaded / event.total * 100);
            sibProgressToast(`Transferring PDF to Zotero… ${percent}%`, false, percent);
            return;
          }
          if (event.lengthComputable && event.total > 0) {
            const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
            const loadedMb = (event.loaded / 1048576).toFixed(1);
            const totalMb = (event.total / 1048576).toFixed(1);
            sibProgressToast(`Downloading PDF… ${percent}% · ${loadedMb}/${totalMb} MB`, false, percent);
          } else if (event.loaded) {
            sibProgressToast(`Downloading PDF… ${(event.loaded / 1048576).toFixed(1)} MB`);
          }
        },
      });
      let pdfs = [];
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await delay(600);
        pdfs = await getPdfAttachments(parent);
        if (pdfs.length) break;
      }
      sib.lastInfo.set(entry.key, { item: parent, pdfs, paper });
      sib.state.set(entry.key, pdfs.length ? 'ok' : 'nopdf');
      sibApplyState(entry, sib.state.get(entry.key));
      sibProgressToast(pdfs.length ? '✓ In Zotero · PDF imported' : 'PDF imported · refresh status', true, pdfs.length ? 100 : null);
      setTimeout(sibRemoveProgressToast, pdfs.length ? 4000 : 8000);
    } catch (error) {
      sibRemoveProgressToast();
      throw error;
    }
  }

  async function sibHandleClick(entry) {
    if (sib.busy.has(entry.key)) return;
    const previous = sib.state.get(entry.key) ?? 'unknown';
    sib.busy.add(entry.key);
    sibApplyState(entry, 'busy');
    try {
      const paper = await sibResolvePaper(entry);
      if (!paper) {
        sibToast('Could not read this paper', 'warn');
        return;
      }

      if (previous === 'unknown') {
        const match = paper.arxivId
          ? await findZoteroItemByArxivId(paper.arxivId, paper.title)
          : await findZoteroItemByText({ title: paper.title, doi: paper.doi });
        if (match.status === 'ambiguous') {
          sibToast('Multiple Zotero matches · not opened', 'warn');
          return;
        }
        if (match.status === 'found') {
          const pdfs = await getPdfAttachments(match.item);
          sib.lastInfo.set(entry.key, { item: match.item, pdfs, paper });
          sib.state.set(entry.key, pdfs.length ? 'ok' : 'nopdf');
          if (pdfs.length) {
            sibToast('✓ In Zotero · opening PDF', 'ok');
            openPdfInZotero(pdfs[0]);
          } else {
            sibToast('In Zotero · no PDF — click again to download', 'info', 6000);
          }
          return;
        }
        sib.lastInfo.set(entry.key, { paper });
        sib.state.set(entry.key, 'missing');
        sibToast('Not in Zotero — click again to add', 'info', 6000);
        return;
      }

      if (previous === 'missing') {
        await sibAddToZotero(entry, paper);
        return;
      }
      if (previous === 'nopdf') {
        await sibImportPdf(entry, paper);
        return;
      }
      if (previous === 'ok') {
        const info = sib.lastInfo.get(entry.key);
        let pdfs = info?.pdfs || [];
        if (info?.item) pdfs = await getPdfAttachments(info.item);
        if (pdfs.length) {
          sibToast('Opening in Zotero…', 'info', 2000);
          openPdfInZotero(pdfs[0]);
          return;
        }
        sib.state.set(entry.key, 'nopdf');
        sibToast('PDF no longer available — click to re-download', 'warn', 6000);
      }
    } catch (error) {
      console.error('[SIB Zotero] Action failed:', error);
      if (error?.offline) {
        sibToast('Zotero connection unavailable', 'warn', 8000, { label: 'Start Zotero', onClick: sibStartZotero });
      } else if (error?.status === 403) {
        sibToast('Zotero local API disabled', 'warn');
      } else {
        const detail = String(error?.message || error || 'Unknown error').replace(/\s+/g, ' ').slice(0, 160);
        sibToast(detail, 'warn', 8000);
      }
    } finally {
      sib.busy.delete(entry.key);
      sibApplyState(entry, sib.state.get(entry.key) ?? previous);
    }
  }

  function sibStartZotero() {
    sibToast('Starting Zotero…', 'info', 2500);
    invokeZotero({ userInitiated: true });
    void (async () => {
      const deadline = Date.now() + CONFIG.startupWaitMs;
      while (Date.now() < deadline) {
        await delay(1000);
        if (await zoteroIsReachable()) {
          sibToast('Zotero is running', 'ok');
          sibRetestUnknownCards();
          return;
        }
      }
      sibToast('Zotero is still unreachable', 'warn');
    })();
  }

  // ---------- Scholar Inbox auto-check ----------

  function sibQueueAutoCheck(entry) {
    if (sib.state.has(entry.key) || sib.autoQueue.has(entry.key) || sib.busy.has(entry.key)) return;
    sib.autoQueue.add(entry.key);
    void sibRunAutoQueue();
  }

  function sibRetestUnknownCards() {
    if (Date.now() < sib.autoCheckPausedUntil) return;
    for (const entry of sib.cards.values()) {
      if (!entry.btn.isConnected) continue;
      if (sib.state.has(entry.key) || sib.autoQueue.has(entry.key)) continue;
      if ((sib.autoAttempts.get(entry.key) || 0) >= 2) continue;
      sibQueueAutoCheck(entry);
    }
  }

  async function sibRunAutoQueue() {
    if (sib.autoRunning) return;
    sib.autoRunning = true;
    try {
      while (sib.autoQueue.size > 0) {
        if (Date.now() < sib.autoCheckPausedUntil) {
          // Zotero is offline; keep the queue and retry after the cooldown.
          break;
        }
        const key = sib.autoQueue.values().next().value;
        sib.autoQueue.delete(key);
        const entry = sib.cards.get(key);
        if (!entry || !entry.btn.isConnected) continue;
        if (sib.state.has(entry.key)) continue;

        try {
          const paper = await sibResolvePaper(entry);
          if (paper && (paper.arxivId || paper.doi || paper.title)) {
            const match = paper.arxivId
              ? await findZoteroItemByArxivId(paper.arxivId, paper.title)
              : await findZoteroItemByText({ title: paper.title, doi: paper.doi });
            if (match.status === 'found') {
              const pdfs = await getPdfAttachments(match.item);
              sib.lastInfo.set(entry.key, { item: match.item, pdfs, paper });
              sib.state.set(entry.key, pdfs.length ? 'ok' : 'nopdf');
              sibApplyState(entry, sib.state.get(entry.key));
            } else if (match.status === 'missing') {
              sib.state.set(entry.key, 'missing');
              sibApplyState(entry, 'missing');
            }
            // 'ambiguous' stays unknown on purpose.
            continue;
          }
        } catch (error) {
          if (error?.offline) {
            sib.autoQueue.add(key);
            sib.autoCheckPausedUntil = Date.now() + 60000;
            log('SIB auto-check paused: Zotero offline');
            setTimeout(sibRetestUnknownCards, 60000);
            break;
          }
          log('SIB auto-check skipped:', error?.message);
          continue;
        }

        // Not resolvable yet (digest rows still loading). Retry a couple of times.
        const attempts = sib.autoAttempts.get(key) || 0;
        if (attempts < 2) {
          sib.autoAttempts.set(key, attempts + 1);
          sib.autoQueue.add(key);
          await delay(2500);
        }
      }
    } finally {
      sib.autoRunning = false;
    }
  }

  // ---------- Scholar Inbox toasts ----------

  function sibEnsureToastWrap() {
    let wrap = document.getElementById('azb-toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'azb-toast-wrap';
      wrap.setAttribute('role', 'status');
      wrap.setAttribute('aria-live', 'polite');
      document.body.appendChild(wrap);
    }
    return wrap;
  }

  function sibToast(message, tone = 'info', ms, action) {
    sibEnsureStyles();
    const wrap = sibEnsureToastWrap();
    const el = document.createElement('div');
    el.className = `azb-toast azb-toast-${tone}`;
    const text = document.createElement('span');
    text.className = 'azb-toast-text';
    text.textContent = message;
    el.appendChild(text);
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'azb-toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        el.remove();
        action.onClick();
      });
      el.appendChild(btn);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'azb-toast-close';
    close.setAttribute('aria-label', 'Dismiss');
    close.textContent = '✕';
    close.addEventListener('click', () => el.remove());
    el.appendChild(close);
    wrap.appendChild(el);
    while (wrap.children.length > 5) wrap.firstElementChild.remove();
    const ttl = tone === 'warn' ? 8000 : (ms ?? 4500);
    setTimeout(() => {
      el.classList.add('azb-toast-out');
      setTimeout(() => el.remove(), 300);
    }, ttl);
  }

  function sibProgressToast(message, done = false, percent = null) {
    sibEnsureStyles();
    const wrap = sibEnsureToastWrap();
    if (!sib.progressEl || !sib.progressEl.isConnected) {
      sib.progressEl = document.createElement('div');
      sib.progressEl.className = 'azb-toast azb-toast-progress';
      wrap.appendChild(sib.progressEl);
    }
    const el = sib.progressEl;
    el.innerHTML = '';
    el.classList.toggle('azb-toast-ok', Boolean(done));
    const text = document.createElement('span');
    text.className = 'azb-toast-text';
    text.textContent = message;
    el.appendChild(text);
    if (percent !== null && Number.isFinite(percent)) {
      const bar = document.createElement('div');
      bar.className = 'azb-toast-bar';
      const fill = document.createElement('div');
      fill.className = 'azb-toast-bar-fill';
      fill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
      bar.appendChild(fill);
      el.appendChild(bar);
    }
    return el;
  }

  function sibRemoveProgressToast() {
    sib.progressEl?.remove();
    sib.progressEl = null;
  }

  async function sibSameOriginDownload(url, onProgress) {
    const response = await fetch(url, { method: 'GET', credentials: 'same-origin', redirect: 'follow' });
    if (!response.ok) {
      const error = new Error(`Scholar Inbox HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const total = Number(response.headers.get('Content-Length') || 0);
    const chunks = [];
    let loaded = 0;
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loaded += value.byteLength;
          onProgress?.({ loaded, total, lengthComputable: total > 0 });
        }
      }
    } else {
      const buffer = await response.arrayBuffer();
      chunks.push(new Uint8Array(buffer));
      loaded = buffer.byteLength;
    }
    const buffer = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return buffer;
  }

  // ---------- Entry point ----------

  function main() {
    if (CONFIG.apiBases.some((base) => new URL(base).origin === location.origin)) {
      const id = location.hash.slice(PDF_UPLOAD.hashPrefix.length);
      if (location.pathname === '/connector/ping' && location.hash.startsWith(PDF_UPLOAD.hashPrefix)
          && /^[a-f0-9]{32}$/.test(id)) void runLocalUploadRelay(id);
      return;
    }
    const arxivId = getArxivId();
    if (arxivId) {
      checkZotero(createUi(), arxivId);
      return;
    }
    if (SIB.hosts.has(location.hostname)) sibWatchPathname();
  }

  main();
})();
