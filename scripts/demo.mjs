import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const record = process.argv.includes('--record');
if (record && process.env.REGISTRY_MODE !== 'compellio')
  throw Error('Recording requires REGISTRY_MODE=compellio');
process.env.SEQUENT_DB = ':memory:';
process.env.ADMIN_PASSWORD = randomUUID();
const { handle } = await import('../server.mjs');
const browser = await chromium.launch();
const server = createServer(handle);
try {
  server.listen(Number(process.env.PORT || 3030), '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const size = { width: 1440, height: 1100 };
  const context = await browser.newContext({
    httpCredentials: { username: 'admin', password: process.env.ADMIN_PASSWORD, origin },
    viewport: size,
    recordVideo: record ? { dir: 'data', size } : undefined,
  });
  const page = await context.newPage();
  const pause = () => (record ? wait(4200) : Promise.resolve());
  page.setDefaultTimeout(55000);
  await page.goto(origin + '/admin?lang=en');
  await pause();
  await page.click('button');
  await page.waitForSelector('.match');
  await page.click('summary');
  await pause();
  const pdf = await context.request.get(
    await page
      .locator('.feedback a')
      .first()
      .evaluate((a) => a.href),
  );
  assert.equal(pdf.status(), 200);
  await page.locator('.feedback a').last().click();
  await page.waitForSelector('[name=credentialId]', { state: 'attached' });
  await pause();
  async function check(buffer, name, expected) {
    await page.setInputFiles('[type=file]', { name, mimeType: 'application/pdf', buffer });
    await page.waitForSelector('button:enabled');
    await pause();
    await page.click('button');
    await page.waitForSelector('.' + expected);
    if (expected === 'match') {
      await page.click('summary');
      await page.locator('details').scrollIntoViewIfNeeded();
      if (record) assert.match(await page.locator('details').innerText(), /urn:tar:eip155/);
    }
    await pause();
  }
  await check(await pdf.body(), 'Original.pdf', 'match');
  await check(
    await (await context.request.get(origin + '/demo/kopja.pdf')).body(),
    'Altered.pdf',
    'mismatch',
  );
  await page.fill('[name=program]', 'Informatike');
  assert.equal(await page.locator('.status.mismatch').count(), 0);
  await page.setViewportSize({ width: 375, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 375));
  const video = page.video();
  await context.close();
  if (record) {
    mkdirSync('data', { recursive: true });
    const source = await video.path();
    const length = Number(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'csv=p=0',
        source,
      ]),
    );
    assert.ok(length > 0 && length <= 119, 'Review raw capture duration before publishing');
    // Publish only after a complete encode and decode so a failed run preserves the last demo.
    const output = source + '.mp4';
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      source,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-threads',
      '4',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      output,
    ]);
    execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', output, '-f', 'null', '-']);
    renameSync(output, 'data/Sequent-demo.mp4');
  }
  console.log('Browser workflow passed.');
} finally {
  server.close();
  await browser.close();
}
