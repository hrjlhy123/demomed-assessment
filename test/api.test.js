import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '../src/api.js';

const first = { patient_id: 'P1', age: 70 };
const second = { patient_id: 'P2', temperature: 102 };
const alerts = {
  high_risk_patients: ['P1'],
  fever_patients: ['P2'],
  data_quality_issues: ['P1', 'P2'],
};

function mockClient(...responses) {
  const requests = [];
  const delays = [];
  const client = createClient('fake-key', {
    async fetch(url, options = {}) {
      requests.push({
        url: new URL(url), method: options.method ?? 'GET',
        headers: new Headers(options.headers), body: options.body,
      });
      // Repeat the last fixture so a malformed page stays malformed on retries.
      const response = responses.length > 1 ? responses.shift() : responses[0];
      if (response instanceof Error) throw response;
      if (response instanceof Response) return response;
      return Response.json(response);
    },
    async sleep(ms) { delays.push(ms); },
  });
  return { client, requests, delays };
}

function page(data, number, total) {
  return {
    data,
    pagination: { page: number, limit: 1, total, totalPages: total, hasNext: number < total },
  };
}

test('GET follows pagination even when the server returns fewer than 20 rows', async () => {
  const { client, requests } = mockClient(page([first], 1, 2), page([second], 2, 2));
  assert.deepEqual(await client.getPatients(), [first, second]);
  assert.deepEqual(requests.map(({ url }) => url.searchParams.get('page')), ['1', '2']);
  for (const { url, method, headers } of requests) {
    assert.equal(method, 'GET');
    assert.match(url.pathname, /\/patients$/);
    assert.equal(url.searchParams.get('limit'), '20');
    assert.equal(headers.get('x-api-key'), 'fake-key');
  }
});

test('without metadata, GET reads results, patients and raw arrays until an empty page', async () => {
  const third = { patient_id: 'P3' };
  const { client, requests } = mockClient({ results: [first] }, { patients: [second] }, [third], []);
  assert.deepEqual(await client.getPatients(), [first, second, third]);
  assert.deepEqual(requests.map(({ url }) => url.searchParams.get('page')), ['1', '2', '3', '4']);
});

test('GET carries string-valued pagination counts across a missing metadata block', async () => {
  const { client, requests } = mockClient(
    { patients: [first], pagination: { total: '2', total_pages: '2', has_next: 'true' } },
    [second],
  );
  assert.deepEqual(await client.getPatients(), [first, second]);
  assert.equal(requests.length, 2);
});

test('GET honors Retry-After in seconds and retries the same page', async () => {
  const limited = new Response(null, { status: 429, headers: { 'Retry-After': '2' } });
  const { client, requests, delays } = mockClient(page([first], 1, 2), limited, page([second], 2, 2));
  assert.deepEqual(await client.getPatients(), [first, second]);
  assert.deepEqual(requests.map(({ url }) => url.searchParams.get('page')), ['1', '2', '2']);
  assert.deepEqual(delays, [2000]);
});

test('GET backs off longer for repeated 429s without a Retry-After header', async () => {
  const { client, delays } = mockClient(
    new Response(null, { status: 429 }), new Response(null, { status: 429 }), page([first], 1, 1),
  );
  assert.deepEqual(await client.getPatients(), [first]);
  assert.equal(delays.length, 2);
  assert.ok(delays[0] >= 5000 && delays[1] > delays[0]);
});

test('GET also respects an HTTP-date Retry-After', async () => {
  const date = new Date(Date.now() + 30_000).toUTCString();
  const limited = new Response(null, { status: 429, headers: { 'Retry-After': date } });
  const { client, delays } = mockClient(limited, page([first], 1, 1));
  await client.getPatients();
  assert.ok(delays[0] >= Date.parse(date) - Date.now() && delays[0] <= 30_000);
});

test('GET stops instead of ignoring an excessive Retry-After', async () => {
  const { client, requests } = mockClient(new Response(null, {
    status: 429, headers: { 'Retry-After': '120' },
  }));
  await assert.rejects(client.getPatients(), /429/);
  assert.equal(requests.length, 1);
});

for (const [name, failure] of [
  ['HTTP 500', new Response(null, { status: 500 })],
  ['HTTP 503', new Response(null, { status: 503 })],
  ['a network error', new TypeError('connection lost')],
  ['invalid JSON', new Response('{')],
]) {
  test(`GET recovers from ${name}`, async () => {
    const { client, requests } = mockClient(failure, page([first], 1, 1));
    assert.deepEqual(await client.getPatients(), [first]);
    assert.equal(requests.length, 2);
  });
}

test('GET gives up after a bounded number of transient failures', async () => {
  const { client, requests } = mockClient(new Response(null, { status: 503 }));
  await assert.rejects(client.getPatients());
  assert.equal(requests.length, 5);
});

test('GET fails immediately on HTTP 401', async () => {
  const { client, requests } = mockClient(new Response(null, { status: 401 }));
  await assert.rejects(client.getPatients());
  assert.equal(requests.length, 1);
});

test('GET errors never print a sensitive transport error or a malformed key', async () => {
  const { client } = mockClient(new TypeError('header contained fake-key'));
  await assert.rejects(client.getPatients(), error => !error.message.includes('fake-key'));
  assert.throws(() => createClient('fake-key\nextra'), error => !error.message.includes('fake-key'));
});

test('GET discards the entire malformed page before retrying it', async () => {
  const { client, requests } = mockClient(
    { data: [first, {}], pagination: { total: 2 } },
    { data: [first, second], pagination: { total: 2 } },
  );
  assert.deepEqual(await client.getPatients(), [first, second]);
  assert.equal(requests.length, 2);
});

for (const [problem, pages] of [
  ['a missing patient ID', [page([{ age: 40 }], 1, 1)]],
  ['a repeated patient ID across pages', [page([first], 1, 2), page([first], 2, 2)]],
  ['a premature empty page', [page([first], 1, 2), page([], 2, 2)]],
  ['an incomplete total', [{ data: [first], pagination: { total: 2, hasNext: false } }]],
  ['a page beyond the reported last page', [[first], { data: [second], pagination: { totalPages: 1 } }]],
  ['an error masquerading as an empty last page', [[first], { success: false, data: [] }]],
  ['a malformed pagination block', [{ data: [first], pagination: 'invalid' }]],
  ['a changed total', [page([first], 1, 2), page([second], 2, 3)]],
]) {
  test(`GET rejects ${problem}`, async () => {
    const { client } = mockClient(...pages);
    await assert.rejects(client.getPatients());
  });
}

test('POST sends exactly the alerts with authentication and returns the full response', async () => {
  const success = { success: true, results: { score: 100 } };
  const { client, requests } = mockClient(success);
  assert.deepEqual(await client.submit(alerts), success);
  assert.equal(requests.length, 1);
  const [{ url, method, headers, body }] = requests;
  assert.equal(method, 'POST');
  assert.match(url.pathname, /\/submit-assessment$/);
  assert.equal(headers.get('x-api-key'), 'fake-key');
  assert.match(headers.get('content-type'), /^application\/json\b/);
  assert.deepEqual(JSON.parse(body), alerts);
});

for (const [name, failure] of [
  ['HTTP 503', new Response(null, { status: 503 })],
  ['a network error', new TypeError('connection lost')],
  ['invalid JSON', new Response('{')],
  ['an unsuccessful response', { success: false }],
]) {
  test(`POST never retries after ${name}`, async () => {
    const { client, requests } = mockClient(failure);
    await assert.rejects(client.submit(alerts));
    assert.equal(requests.length, 1);
  });
}
