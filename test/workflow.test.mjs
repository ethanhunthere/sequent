import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { PDFParse } from 'pdf-parse';
import { extract } from '../documents.mjs';

const mode = process.env.SEQUENT_TEST_REGISTRY || 'local';
const password = randomUUID();

async function start(t, database, overrides = {}) {
  if (!process.env.SEQUENT_TEST_HTTP) {
    Object.assign(process.env, {
      ADMIN_PASSWORD: password,
      REGISTRY_MODE: mode,
      SEQUENT_DB: database,
      DEMO_REGISTRY_DOWN: '0',
      ...overrides,
    });
    const { handle } = await import('../server.mjs?' + randomUUID());
    return async (url, options = {}) => {
      const headers = Object.fromEntries(new Headers(options.headers));
      const req = {
        method: options.method || 'GET',
        url,
        headers,
        async *[Symbol.asyncIterator]() {
          if (options.body) yield Buffer.from(options.body);
        },
      };
      let response, status, responseHeaders;
      await handle(req, {
        setHeader() {},
        writeHead(code, values) {
          status = code;
          responseHeaders = values;
        },
        end(body) {
          response = new Response(body, { status, headers: responseHeaders });
        },
      });
      return response;
    };
  }
  const child = spawn(process.execPath, ['start.mjs'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      ADMIN_PASSWORD: password,
      REGISTRY_MODE: mode,
      SEQUENT_DB: database,
      DEMO_REGISTRY_DOWN: '0',
      ...overrides,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  });
  const ready = new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8');
    let logs = '';
    child.stdout.on('data', (chunk) => {
      logs += chunk;
      const address = logs.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address) resolve(address);
    });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error('Sequent exited before startup: ' + code)));
  });
  const origin = await ready;
  return (path, options) => fetch(origin + path, options);
}

async function submit(base, route, data, { admin = false, type = 'application/json' } = {}) {
  const headers = { 'Content-Type': type, 'X-Sequent-Request': '1' };
  if (admin) headers.Authorization = 'Basic ' + Buffer.from('admin:' + password).toString('base64');
  const response = await base(route, {
    method: 'POST',
    headers,
    body: type === 'application/json' ? JSON.stringify(data) : data,
  });
  const result = response.status === 401 ? {} : await response.json();
  return { statusCode: response.status, ...result };
}

test('issuing, registering and verifying a university diploma', { timeout: 75_000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'sequent-test-'));
  const database = join(folder, 'test.sqlite');

  try {
    const base = await start(t, database);
    const pdf = await (await base('/demo/diploma.pdf')).arrayBuffer();
    const original = await submit(base, '/api/extract', pdf, { type: 'application/pdf' });
    assert.equal(original.claims.holder, 'Arta Leka');
    assert.equal(original.claims.program, 'Informatike');

    const parsed = new PDFParse({ data: new Uint8Array(pdf) });
    try {
      const image = await parsed.getScreenshot({
        partial: [1],
        desiredWidth: 2000,
        imageDataUrl: false,
        imageBuffer: true,
      });
      assert.deepEqual(await extract(Buffer.from(image.pages[0].data), 'image/png'), original.claims);
    } finally {
      await parsed.destroy();
    }

    const claims = original.claims;
    assert.equal((await submit(base, '/api/register', claims)).statusCode, 401);
    assert.equal((await submit(base, '/api/verify', claims)).status, 'unavailable');
    const register = (data) => submit(base, '/api/register', data, { admin: true });
    const first = await register(claims);
    assert.equal(first.statusCode, 200, JSON.stringify(first));
    assert.match(first.reference.id, mode === 'compellio' ? /^urn:tar:eip155\./ : /^demo:/);
    assert.deepEqual((await register(claims)).reference, first.reference);

    const alteredPdf = await (await base('/demo/kopja.pdf')).arrayBuffer();
    const copy = await submit(base, '/api/extract', alteredPdf, { type: 'application/pdf' });
    assert.equal(copy.claims.program, 'Juridik');
    const verified = await submit(base, '/api/verify', claims);
    assert.equal(verified.status, 'match');
    assert.match(verified.diplomaHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(verified.reference, first.reference);
    assert.equal((await base(first.download)).status, 401);
    const issued = await base(first.download, {
      headers: { Authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64') },
    });
    assert.equal(issued.status, 200);
    assert.deepEqual(await extract(Buffer.from(await issued.arrayBuffer()), 'application/pdf'), claims);
    const credentialId = first.verify.split('/').pop();
    assert.equal((await submit(base, '/api/verify', { ...claims, credentialId })).status, 'match');
    assert.equal(
      (await submit(base, '/api/verify', { ...claims, credentialId: randomUUID() })).status,
      'mismatch',
    );
    const page = await (await base(first.verify + '?lang=en')).text();
    assert.ok(page.includes(credentialId) && !page.includes(claims.holder));
    assert.equal((await register({ ...claims, date: '2026-02-29' })).statusCode, 400);
    assert.equal((await register({ ...claims, holder: 'A\u202eB' })).statusCode, 400);
    if (mode === 'compellio') {
      assert.match(verified.transaction.transactionHash, /^0x[a-f0-9]{64}$/);
      assert.match(verified.transaction.blockNumber, /^[1-9][0-9]*$/);
    }
    const duplicate = await submit(base, '/api/verify', claims);
    assert.equal(duplicate.statusCode, 200);
    assert.equal(duplicate.status, 'match');
    assert.equal(duplicate.diplomaHash, verified.diplomaHash);
    assert.deepEqual(duplicate.reference, verified.reference);
    assert.deepEqual(duplicate.transaction, verified.transaction);
    assert.equal((await submit(base, '/api/verify', copy.claims)).status, 'mismatch');
    assert.equal((await register(copy.claims)).statusCode, 400);

    const db = new DatabaseSync(database);
    try {
      db.exec('UPDATE university_diplomas SET reference = NULL');
    } finally {
      db.close();
    }
    assert.deepEqual((await register(claims)).reference, first.reference);

    const offline = await start(t, database, {
      DEMO_REGISTRY_DOWN: '1',
      CHAIN_RPC_URL: 'http://127.0.0.1:1',
    });
    assert.equal((await submit(offline, '/api/verify', claims)).status, 'unavailable');
  } finally {
    t.after(() => rm(folder, { recursive: true, force: true }));
  }
});
