import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checksum, createRegistry } from './registry.mjs';
import { extract, makePdf } from './documents.mjs';

const mode = process.env.REGISTRY_MODE || 'local';
const filename = process.env.SEQUENT_DB || 'data/sequent.sqlite';
const password = process.env.ADMIN_PASSWORD;
if (!password) throw new Error('Set ADMIN_PASSWORD in .env.');
mkdirSync(dirname(filename), { recursive: true });
const db = new DatabaseSync(filename);
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS university_diplomas (
    number TEXT NOT NULL, mode TEXT NOT NULL, claims TEXT NOT NULL, id TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL, reference TEXT, PRIMARY KEY (number, mode)
  );
  CREATE TABLE IF NOT EXISTS verification_receipts (
    diploma_hash TEXT PRIMARY KEY, reference TEXT, transaction_info TEXT
  );`);
const registry = createRegistry(db, mode);
let registering = false;

const demo = {
  number: 'UNI-2026-0042', holder: 'Arta Leka', program: 'Informatike',
  issuer: 'Universiteti Fiktiv Horizont', date: '2026-11-21',
};

class InputError extends Error {}
function validate(value) {
  const fields = ['number', 'holder', 'program', 'issuer', 'date'];
  const claims = {};
  for (const key of fields) {
    const field = value?.[key];
    if (typeof field !== 'string' || !field.isWellFormed() || !field.trim() || field.length > 120 || /[\r\n]/.test(field)) {
      throw new InputError('Plotëso të gjitha fushat e diplomës.');
    }
    claims[key] = field.normalize('NFC').trim().replace(/\s+/g, ' ');
  }
  claims.number = claims.number.toUpperCase();
  if (!/^[A-Z0-9-]{3,40}$/.test(claims.number)) throw new InputError('Numri i diplomës është i pavlefshëm.');
  const date = new Date(claims.date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(claims.date) || Number.isNaN(+date) || date.toISOString().slice(0, 10) !== claims.date) {
    throw new InputError('Data duhet të jetë në formatin VVVV-MM-DD.');
  }
  return claims;
}

const html = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const authHash = value => createHash('sha256').update(value).digest();
const expectedAuth = authHash('Basic ' + Buffer.from('admin:' + password).toString('base64'));

function layout(title, content) {
  return `<!doctype html><html lang="sq"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${html(title)} · Sequent</title><link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script>
  <header><nav><a class="brand" href="/">Sequent</a><a href="/admin">Paneli i universitetit</a>
  <span class="mode">${mode === 'local' ? 'Demo lokale' : 'Compellio Registry'}</span></nav></header>
  <main>${content}</main></html>`;
}

function inputs(value = {}) {
  const fields = { number: 'Numri i diplomës', holder: 'Emri i diplomuarit', program: 'Programi', issuer: 'Universiteti', date: 'Data e lëshimit' };
  return Object.entries(fields).map(([key, label]) => `<label>${label}<input name="${key}" ${key === 'date' ? 'type="date"' : ''}
      value="${html(value[key])}" maxlength="120" required></label>`).join('');
}

function payload(row, claims) {
  // The TAR contains the salted proof and a random ID. The diploma fields stay in Sequent.
  return { type: 'UniversityDiploma', schemaVersion: 1, id: row.id, digest: checksum({ salt: row.salt, claims }) };
}

async function enroll(claims) {
  let row = db.prepare('SELECT * FROM university_diplomas WHERE number = ? AND mode = ?').get(claims.number, mode);
  if (row && checksum(JSON.parse(row.claims)) !== checksum(claims)) {
    throw new InputError('Ky numër diplome i përket një regjistrimi tjetër.');
  }
  if (row?.reference) return JSON.parse(row.reference);
  if (registering) throw new InputError('Një diplomë po regjistrohet. Provo përsëri pas pak.');
  const recovering = Boolean(row && registry.recover);
  if (!row) {
    row = { id: randomUUID(), salt: randomUUID(), claims: JSON.stringify(claims) };
    db.prepare('INSERT INTO university_diplomas (number, mode, claims, id, salt) VALUES (?, ?, ?, ?, ?)')
      .run(claims.number, mode, row.claims, row.id, row.salt);
  }
  registering = true;
  try {
    const record = payload(row, claims);
    const reference = recovering ? await registry.recover(record) : await registry.register(record);
    if (!reference) throw new InputError('Regjistrimi i mëparshëm është i pakonfirmuar. Kontrollo regjistrin dhe provo përsëri.');
    if (mode === 'compellio' && await registry.proof(reference) !== checksum(record)) throw new Error('Proof mismatch');
    db.prepare('UPDATE university_diplomas SET reference = ? WHERE id = ?').run(JSON.stringify(reference), row.id);
    return reference;
  } finally {
    registering = false;
  }
}

async function recordVerification(diplomaHash) {
  const existing = db.prepare('SELECT * FROM verification_receipts WHERE diploma_hash = ?').get(diplomaHash);
  if (existing?.reference) {
    return { duplicate: true, reference: JSON.parse(existing.reference), transaction: JSON.parse(existing.transaction_info) };
  }
  if (registering) throw new Error('Registry write in progress');

  // Reuse the same receipt payload after an interrupted request. The TAR contains no diploma fields.
  const record = { type: 'DiplomaVerification', schemaVersion: 1, id: 'verification:' + diplomaHash, diplomaHash };
  if (!existing) db.prepare('INSERT INTO verification_receipts (diploma_hash) VALUES (?)').run(diplomaHash);
  registering = true;
  try {
    const reference = existing && registry.recover ? await registry.recover(record) : await registry.register(record);
    if (!reference || await registry.proof(reference) !== checksum(record)) throw new Error('Verification receipt is unconfirmed');
    const transaction = registry.transaction ? await registry.transaction(reference) : null;
    db.prepare('UPDATE verification_receipts SET reference = ?, transaction_info = ? WHERE diploma_hash = ?')
      .run(JSON.stringify(reference), JSON.stringify(transaction), diplomaHash);
    return { duplicate: Boolean(existing && registry.recover), reference, transaction };
  } finally {
    registering = false;
  }
}

async function verify(claims) {
  const row = db.prepare('SELECT * FROM university_diplomas WHERE number = ? AND mode = ? AND reference IS NOT NULL')
    .get(claims.number, mode);
  if (!row) {
    return {
      status: 'unavailable',
      message: 'Verifikimi s’është i disponueshëm. Nuk u gjet regjistrim për këtë numër.',
    };
  }
  try {
    const reference = JSON.parse(row.reference);
    const proof = await registry.proof(reference);
    const diplomaHash = checksum(payload(row, claims));
    if (diplomaHash !== proof) return { status: 'mismatch', message: 'Nuk përputhet' };
    const { duplicate, ...receipt } = await recordVerification(diplomaHash);
    return {
      status: duplicate ? 'exists' : 'match',
      message: duplicate
        ? mode === 'compellio' ? 'Diploma ekziston në blockchain.' : 'Diploma ekziston në regjistrin testues.'
        : 'Përputhet.',
      diplomaHash,
      ...receipt,
    };
  } catch {
    return { status: 'unavailable', message: 'Verifikimi ose regjistrimi i provës s’është i disponueshëm. Provo përsëri më vonë.' };
  }
}

async function body(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw new InputError('Skedari është tepër i madh.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new InputError('Kërkesa është tepër e madhe.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new InputError('Kërkohet JSON.');
  const data = await body(req, 8_000);
  try { return JSON.parse(data.toString()); } catch { throw new InputError('JSON i pavlefshëm.'); }
}

const assets = {
  '/style.css': ['text/css', readFileSync(new URL('./style.css', import.meta.url))],
  '/app.js': ['text/javascript', readFileSync(new URL('./app.js', import.meta.url))],
};

createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  function send(status, content, type = 'text/html') {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    res.end(content);
  }
  const json = (status, value) => send(status, JSON.stringify(value), 'application/json; charset=utf-8');
  const page = (title, value) => send(200, layout(title, value), 'text/html; charset=utf-8');
  try {
    if (req.method === 'GET' && Object.hasOwn(assets, path)) {
      const [type, content] = assets[path];
      return send(200, content, type + '; charset=utf-8');
    }
    if ((path === '/admin' || path === '/api/register') &&
        !timingSafeEqual(authHash(req.headers.authorization || ''), expectedAuth)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Sequent"');
      return send(401, layout('Hyrja', '<h1>Hyr si administrator</h1>'), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && path === '/') {
      return page('Verifiko diplomën', `<h1>Verifiko diplomën</h1><p>Kontrollo nëse të dhënat përputhen me diplomën e regjistruar nga universiteti.</p>
      <div class="columns"><section class="card"><h2>Ngarko një kopje</h2>
      <label>PDF ose foto deri në 5 MB<input type="file" accept=".pdf,.png,.jpg,.jpeg" data-upload></label>
      <p data-extract-status aria-live="polite"></p>
      <p>Provoje me dokumentet fiktive të demos.</p><p><a href="/demo/diploma.pdf">Diploma origjinale</a> · <a href="/demo/kopja.pdf">Kopja e ndryshuar</a></p></section>
      <form class="card" data-form="verify"><h2>Kontrollo fushat</h2>${inputs()}
      <button type="submit" class="action">Verifiko diplomën</button><p class="feedback" aria-live="polite"></p></form></div>`);
    }
    if (req.method === 'GET' && path === '/admin') {
      return page('Paneli i universitetit', `<h1>Regjistro një diplomë të lëshuar</h1><p>Të dhënat më poshtë simulojnë eksportin nga sistemi i universitetit.</p>
      <div class="columns"><form class="card" data-form="register">${inputs(demo)}
      <button type="submit" class="action">Regjistro në Compellio</button><p class="feedback" aria-live="polite"></p></form>
      <section class="card"><h2>Diploma nga sistemi i universitetit</h2><p>Universiteti Fiktiv Horizont e ka lëshuar këtë dokument për demonstrim.</p>
      <a href="/demo/diploma.pdf">Shkarko diplomën e lëshuar</a></section></div>`);
    }
    if (req.method === 'GET' && ['/demo/diploma.pdf', '/demo/kopja.pdf'].includes(path)) {
      const copy = path.endsWith('/kopja.pdf') ? { ...demo, program: 'Juridik' } : demo;
      res.setHeader('Content-Disposition', `attachment; filename="${path.split('/').pop()}"`);
      return send(200, await makePdf(copy), 'application/pdf');
    }
    if (req.method === 'POST' && path === '/api/extract') {
      const file = await body(req, 5 * 1024 * 1024);
      try {
        return json(200, { claims: await extract(file, req.headers['content-type']) });
      } catch (error) {
        console.error(error.message);
        return json(400, { message: 'Dokumenti nuk u lexua. Provo një skedar tjetër ose plotëso fushat.' });
      }
    }
    if (req.method === 'POST' && path === '/api/register') {
      if (req.headers['x-sequent-request'] !== '1') return json(403, { message: 'Kërkesa u refuzua.' });
      const reference = await enroll(validate(await readJson(req)));
      return json(200, { status: 'match', message: 'Diploma u regjistrua.', reference });
    }
    if (req.method === 'POST' && path === '/api/verify') {
      const result = await verify(validate(await readJson(req)));
      return json(result.status === 'exists' ? 409 : 200, result);
    }
    return json(404, { message: 'Faqja nuk u gjet.' });
  } catch (error) {
    if (error instanceof InputError) return json(400, { message: error.message });
    console.error(error.message);
    return json(503, { message: 'Shërbimi s’është i disponueshëm. Provo përsëri më vonë.' });
  }
}).listen(Number(process.env.PORT || 3030), process.env.HOST || '127.0.0.1', function () {
  const { address, port } = this.address();
  console.log(`Sequent · ${mode} · http://${address}:${port}`);
});
