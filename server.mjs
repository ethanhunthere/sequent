import { layout, verificationPage, issuancePage } from './views.mjs';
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
 `);
const registry = createRegistry(db, mode);
let registering = false;

const demo = {
  number: 'UNI-2026-0042',
  holder: 'Arta Leka',
  program: 'Informatike',
  issuer: 'Universiteti Fiktiv Horizont',
  date: '2026-11-21',
};

class InputError extends Error {
  constructor(message, english = 'Check all fields and retry.') {
    super(message);
    this.english = english;
  }
}
function validate(value) {
  const fields = ['number', 'holder', 'program', 'issuer', 'date'];
  const claims = {};
  for (const key of fields) {
    const field = value?.[key];
    if (
      typeof field !== 'string' ||
      !field.isWellFormed() ||
      !field.trim() ||
      field.length > 120 ||
      /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(field)
    ) {
      throw new InputError('Plotëso të gjitha fushat e diplomës.');
    }
    claims[key] = field.normalize('NFC').trim().replace(/\s+/g, ' ');
  }
  claims.number = claims.number.toUpperCase();
  if (!/^[A-Z0-9-]{3,40}$/.test(claims.number))
    throw new InputError(
      'Numri i diplomës është i pavlefshëm.',
      'Use 3–40 letters A–Z, digits or hyphens for the diploma number.',
    );
  const date = new Date(claims.date + 'T00:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(claims.date) ||
    Number.isNaN(+date) ||
    date.toISOString().slice(0, 10) !== claims.date
  ) {
    throw new InputError('Data duhet të jetë në formatin VVVV-MM-DD.', 'Enter a valid issue date.');
  }
  return claims;
}

const authHash = (value) => createHash('sha256').update(value).digest();
const expectedAuth = authHash('Basic ' + Buffer.from('admin:' + password).toString('base64'));

function payload(row, claims) {
  // The TAR contains the salted proof and a random ID. The diploma fields stay in Sequent.
  return {
    type: 'UniversityDiploma',
    schemaVersion: 1,
    id: row.id,
    digest: checksum({ salt: row.salt, claims }),
  };
}

async function enroll(claims) {
  let row = db
    .prepare('SELECT * FROM university_diplomas WHERE number = ? AND mode = ?')
    .get(claims.number, mode);
  if (row && checksum(JSON.parse(row.claims)) !== checksum(claims)) {
    throw new InputError(
      'Ky numër diplome i përket një regjistrimi tjetër.',
      'This number is already assigned to different details.',
    );
  }
  if (row?.reference) {
    const reference = JSON.parse(row.reference);
    if ((await registry.proof(reference)) !== checksum(payload(row, claims)))
      throw new Error('Proof mismatch');
    return reference;
  }
  if (registering)
    throw new InputError(
      'Një diplomë po regjistrohet. Provo përsëri pas pak.',
      'An issuance is in progress. Retry shortly.',
    );
  const recovering = Boolean(row && registry.recover);
  if (!row) {
    row = { id: randomUUID(), salt: randomUUID(), claims: JSON.stringify(claims) };
    db.prepare(
      'INSERT INTO university_diplomas (number, mode, claims, id, salt) VALUES (?, ?, ?, ?, ?)',
    ).run(claims.number, mode, row.claims, row.id, row.salt);
  }
  registering = true;
  try {
    const record = payload(row, claims);
    let reference;
    try {
      reference = recovering ? await registry.recover(record) : await registry.register(record);
    } catch (error) {
      // A refused connection never reached DCAP. Keep ambiguous writes for lookup only.
      if (!recovering && error.cause?.code === 'ECONNREFUSED') {
        db.prepare('DELETE FROM university_diplomas WHERE id = ? AND reference IS NULL').run(row.id);
      }
      throw error;
    }
    if (!reference)
      throw new InputError(
        'Regjistrimi i mëparshëm është i pakonfirmuar. Kontrollo regjistrin dhe provo përsëri.',
        'Previous issuance unconfirmed. Check the registry before retrying.',
      );
    if ((await registry.proof(reference)) !== checksum(record)) throw new Error('Proof mismatch');
    db.prepare('UPDATE university_diplomas SET reference = ? WHERE id = ?').run(
      JSON.stringify(reference),
      row.id,
    );
    return reference;
  } finally {
    registering = false;
  }
}

async function verify(claims, credentialId) {
  const row = db
    .prepare('SELECT * FROM university_diplomas WHERE number = ? AND mode = ? AND reference IS NOT NULL')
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
    if (checksum(payload(row, JSON.parse(row.claims))) !== proof)
      throw new Error('Stored record is inconsistent');
    const diplomaHash = checksum(payload(row, claims));
    if (diplomaHash !== proof) return { status: 'mismatch', message: 'Nuk përputhet' };
    if (credentialId && credentialId !== row.id) return { status: 'mismatch', message: 'Nuk përputhet' };
    // Transaction metadata is supplementary. The chain checksum has already been checked.
    const transaction = registry.transaction
      ? await registry.transaction(reference).catch(() => null)
      : null;
    return {
      status: 'match',
      message: 'Përputhet.',
      diplomaHash,
      reference,
      transaction,
    };
  } catch {
    return {
      status: 'unavailable',
      message: 'Verifikimi s’është i disponueshëm. Provo përsëri më vonë.',
    };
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
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new InputError('Kërkohet JSON.');
  const data = await body(req, 8_000);
  try {
    return JSON.parse(data.toString());
  } catch {
    throw new InputError('JSON i pavlefshëm.');
  }
}

const assets = {
  '/style.css': ['text/css', readFileSync(new URL('./style.css', import.meta.url))],
  '/app.js': ['text/javascript', readFileSync(new URL('./app.js', import.meta.url))],
};

const origin = new URL(process.env.PUBLIC_URL || 'http://127.0.0.1:' + (process.env.PORT || 3030));
if (
  !['http:', 'https:'].includes(origin.protocol) ||
  origin.username ||
  origin.password ||
  origin.pathname !== '/'
) {
  throw new Error('PUBLIC_URL must be an HTTP(S) origin.');
}
const credentialPath = /^\/verify\/([a-f0-9-]{36})$/;

export async function handle(req, res) {
  const en = /[?&]lang=en(?:&|$)/.test(req.url);
  const language = en ? '?lang=en' : '';
  const path = req.url.split('?')[0];
  function send(status, content, type = 'text/html') {
    res.writeHead(status, {
      'Content-Type': type,
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    res.end(content);
  }
  const json = (status, value) => send(status, JSON.stringify(value), 'application/json; charset=utf-8');
  const page = (title, value) =>
    send(200, layout(title, value, mode, en, path), 'text/html; charset=utf-8');
  try {
    if (req.method === 'GET' && Object.hasOwn(assets, path)) {
      const [type, content] = assets[path];
      return send(200, content, type + '; charset=utf-8');
    }
    if (
      (path === '/admin' || path.startsWith('/issued/') || path === '/api/register') &&
      !timingSafeEqual(authHash(req.headers.authorization || ''), expectedAuth)
    ) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Sequent"');
      return send(
        401,
        layout(
          'Sequent',
          en ? '<h1>Sign in as administrator</h1>' : '<h1>Hyr si administrator</h1>',
          mode,
          en,
        ),
        'text/html; charset=utf-8',
      );
    }
    const credentialId = credentialPath.exec(path)?.[1];
    if (req.method === 'GET' && (path === '/' || credentialId)) {
      return page(en ? 'Verify diploma' : 'Verifiko diplomën', verificationPage(en, credentialId));
    }
    if (req.method === 'GET' && path === '/admin') {
      return page(en ? 'Issue diploma' : 'Lësho diplomën', issuancePage(en, demo));
    }
    const issued = /^\/issued\/([a-f0-9-]{36})\.pdf$/.exec(path);
    if (req.method === 'GET' && issued) {
      const row = db
        .prepare('SELECT * FROM university_diplomas WHERE id = ? AND mode = ? AND reference IS NOT NULL')
        .get(issued[1], mode);
      if (!row) return json(404, { message: 'Unknown diploma' });
      const claims = JSON.parse(row.claims);
      if ((await registry.proof(JSON.parse(row.reference))) !== checksum(payload(row, claims))) {
        throw new Error('Issued fields disagree with the registry');
      }
      res.setHeader('Content-Disposition', `attachment; filename="${claims.number}.pdf"`);
      return send(
        200,
        await makePdf(claims, origin.origin + '/verify/' + row.id + language),
        'application/pdf',
      );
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
        return json(400, {
          message: 'Dokumenti nuk u lexua. Provo një skedar tjetër ose plotëso fushat.',
        });
      }
    }
    if (req.method === 'POST' && path === '/api/register') {
      if (req.headers['x-sequent-request'] !== '1') return json(403, { message: 'Kërkesa u refuzua.' });
      const claims = validate(await readJson(req));
      const reference = await enroll(claims);
      const { id } = db
        .prepare('SELECT id FROM university_diplomas WHERE number = ? AND mode = ?')
        .get(claims.number, mode);
      return json(200, {
        status: 'match',
        message: 'Diploma u regjistrua.',
        reference,
        download: '/issued/' + id + '.pdf' + language,
        verify: '/verify/' + id + language,
      });
    }
    if (req.method === 'POST' && path === '/api/verify') {
      const input = await readJson(req);
      const result = await verify(validate(input), input.credentialId);
      return json(200, result);
    }
    return json(404, { message: 'Faqja nuk u gjet.' });
  } catch (error) {
    if (error instanceof InputError)
      return json(400, { message: error.message, errorEnglish: error.english });
    console.error(error.message);
    return json(503, {
      errorEnglish: 'Service unavailable. Check the registry and retry.',
      message: 'Shërbimi s’është i disponueshëm. Provo përsëri më vonë.',
    });
  }
}
