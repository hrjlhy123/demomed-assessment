import { setTimeout as sleepMs } from 'node:timers/promises';

const baseUrl = 'https://assessment.ksensetech.com/api';
const maxAttempts = 5;
const pageSize = 20;

function retryAfterMs(header) {
  if (!header) return 0;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

function count(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid pagination count');
  return value;
}

// Validate a complete page before changing any state. A retry must see the same prior pages.
function parsePage(body, page, seen, previous) {
  if (body?.success === false) throw new Error('Patient request marked unsuccessful');
  const rows = Array.isArray(body) ? body : body?.data ?? body?.patients ?? body?.results;
  if (!Array.isArray(rows)) throw new Error('Missing patient list');
  const ids = new Set();
  for (const row of rows) {
    const id = row?.patient_id;
    if (typeof id !== 'string' || !id || id !== id.trim()) throw new Error('Invalid patient_id');
    if (seen.has(id) || ids.has(id)) throw new Error('Duplicate patient_id');
    ids.add(id);
  }

  const meta = body.pagination ?? {};
  if (typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Invalid pagination');
  const total = count(meta.total, previous?.total);
  const pages = count(meta.totalPages ?? meta.total_pages, previous?.pages);
  if (count(meta.page, page) !== page ||
      (previous?.total != null && total !== previous.total) ||
      (previous?.pages != null && pages !== previous.pages)) {
    throw new Error('Pagination changed during retrieval');
  }

  const received = seen.size + rows.length;
  const more = meta.hasNext ?? meta.has_next;
  const signals = [];
  if (more != null) {
    if (![true, false, 'true', 'false'].includes(more)) throw new Error('Invalid hasNext');
    signals.push(more === true || more === 'true');
  }
  if (pages != null) signals.push(page < pages);
  if (total != null) signals.push(received < total);
  // Without metadata, a short page alone doesn't prove it's the last one.
  const hasNext = signals[0] ?? (rows.length > 0);
  if ((total != null && received > total) || (pages != null && page > pages && rows.length) ||
      signals.some(value => value !== hasNext) ||
      (!rows.length && (hasNext || previous?.requiresNext))) {
    throw new Error('Incomplete or inconsistent pagination');
  }
  return { rows, ids, hasNext, requiresNext: hasNext && signals.length > 0, total, pages };
}

export function createClient(apiKey, {
  fetch = globalThis.fetch,
  sleep = sleepMs,
  onRetry = () => {},
} = {}) {
  if (!apiKey?.trim()) throw new Error('Set DEMOMED_API_KEY before running the assessment.');
  if (/[^\x21-\x7e]/.test(apiKey.trim())) throw new Error('Invalid DEMOMED_API_KEY format.');

  function request(path, options) {
    return fetch(baseUrl + path, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { 'x-api-key': apiKey.trim(), ...options?.headers },
    });
  }

  async function getPage(page, seen, previous) {
    const path = `/patients?page=${page}&limit=${pageSize}`;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let response;
      let reason;
      try {
        response = await request(path);
        if (response.ok) return parsePage(await response.json(), page, seen, previous);
        reason = `HTTP ${response.status}`;
        await response.body?.cancel();
      } catch (error) {
        // Transport and JSON parser errors can include header values or patient data.
        if (!response) reason = error.name === 'TimeoutError' ? 'Request timed out' : 'Network error';
        else reason = error instanceof SyntaxError ? 'Invalid JSON' : error.message;
      }

      const status = response?.status;
      const permanent = status && !response.ok && status !== 429 && status < 500;
      const retryAfter = retryAfterMs(response?.headers.get('retry-after'));
      if (permanent || attempt === maxAttempts || retryAfter > 60_000) {
        throw new Error(`GET patients page ${page} failed after ${attempt} attempt(s): ${reason}`);
      }
      // Rate limits can last much longer than an intermittent server failure.
      const base = status === 429 && !retryAfter ? 5000 : 300;
      const backoff = Math.min(30_000, base * 2 ** (attempt - 1)) + Math.random() * 200;
      const delay = Math.max(retryAfter, backoff);
      onRetry({ page, reason, delay });
      await sleep(delay);
    }
  }

  async function getPatients() {
    const patients = [];
    const seen = new Set();
    let previous;
    for (let page = 1; page <= 1000; page++) {
      previous = await getPage(page, seen, previous);
      for (const id of previous.ids) seen.add(id);
      patients.push(...previous.rows);
      if (!previous.hasNext) return patients;
    }
    throw new Error('Exceeded 1000 pages without reaching the end of the patient list.');
  }

  // A lost response might still cost an attempt. Never replay the POST automatically.
  async function submit(alerts) {
    let response;
    let body;
    try {
      response = await request('/submit-assessment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(alerts),
      });
      if (response.ok) body = await response.json();
    } catch {
      throw new Error('Submission outcome unknown. Check your attempts before retrying.');
    }
    if (!response.ok || body?.success !== true || !body.results) {
      throw new Error(`Submission not confirmed (HTTP ${response.status}). Check your attempts before retrying.`);
    }
    return body;
  }

  return { getPatients, submit };
}
