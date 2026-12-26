import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.join(import.meta.dirname, '..');
const ORIGIN = 'http://editor.test';
const DRAFT_KEY = 'pmr_editor_draft_v1_operator1';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
const minutesAgo = n => new Date(Date.now() - n * 60000).toISOString();

// Firestore ditiru: GET 404, PATCH ditampung. Tidak ada request yang keluar.
async function withEditor(storage, fn) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, serviceWorkers: 'block' });
    const pushes = [];
    await ctx.route(/^https?:/, route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN) {
        const name = url.pathname === '/' ? 'index.html' : `public${url.pathname}`;
        const file = path.join(ROOT, name);
        return fs.existsSync(file)
          ? route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' })
          : route.fulfill({ status: 404 });
      }
      if (url.pathname.includes('/diloc_admin_mode/')) {
        if (req.method() !== 'PATCH') return route.fulfill({ status: 404, json: {} });
        pushes.push(req.postDataJSON());
        return route.fulfill({ json: {} });
      }
      return route.abort();
    });
    await ctx.addInitScript(items => {
      if (!localStorage.getItem('seeded')) {
        localStorage.setItem('seeded', '1');
        for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
      }
    }, storage);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(ORIGIN);
    await page.locator('.excel-input[data-index="0"]').waitFor();
    await fn(page, pushes);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

const ids = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/operator1.json'), 'utf8'));
const cellsOf = push => push.fields.cells.arrayValue.values.map(v => v.mapValue.fields);
const badge = page => page.locator('#filledCountBadge').innerText();

test('waktu isi per sel terkirim, sel lain tetap waktu lama', async () => {
  await withEditor({ diloc_admin_mode_unlocked_v1: '1' }, async (page, pushes) => {
    const [idA, idB] = await page.evaluate(() => [0, 1].map(i => currentParameters[i].id));
    const old = minutesAgo(90);
    await page.evaluate(([key, values, filledAt]) => {
      localStorage.setItem(key, JSON.stringify({ values, filledAt, updatedAt: Date.now() }));
    }, [DRAFT_KEY, { [idA]: '10.5', [idB]: '20.5' }, { [idA]: old, [idB]: old }]);
    await page.reload();
    await page.locator(`#input_${idA}.cell-old`).waitFor();
    assert.match(await badge(page), /Terisi: 2 \/ 167 · 2 lama/);

    const start = Date.now();
    await page.locator(`#input_${idA}`).fill('11.5');
    await page.locator(`#input_${idA}`).blur();
    await assert.doesNotReject(page.waitForFunction(() => adminLiveSyncState === 'synced'));
    assert.match(await badge(page), /· 1 lama/);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

    const cells = cellsOf(pushes.at(-1));
    assert.equal(cells.length, ids.length);
    assert.equal(cells[0].value.stringValue, '11.5');
    assert.ok(Date.parse(cells[0].filledAt.stringValue) >= start - 1000);
    assert.equal(cells[1].filledAt.stringValue, old);
    assert.equal(cells[2].filledAt.stringValue, '');
    assert.ok(!('checked' in cells[0]));
    if (process.env.PUSH_OUT) fs.writeFileSync(process.env.PUSH_OUT, JSON.stringify(pushes.at(-1)));

    await page.reload();
    await page.locator(`#input_${idB}.cell-old`).waitFor();
    assert.match(await badge(page), /· 1 lama/);
  });
});

test('mengosongkan sel ikut menghapus waktunya', async () => {
  await withEditor({}, async page => {
    const input = page.locator('.excel-input[data-index="0"]');
    await input.fill('5');
    await input.fill('');
    await input.blur();
    assert.deepEqual(await page.evaluate(() => Object.values(currentFilledAt)), ['']);
    assert.equal(await page.evaluate(k => localStorage.getItem(k), DRAFT_KEY), null);
  });
});

test('import: file lama tanpa waktu dianggap lama, waktu dari file dipertahankan', async () => {
  await withEditor({}, async page => {
    const fresh = minutesAgo(5);
    const cells = ids.map((_, index) => ({ index, value: index < 2 ? '7.5' : '', checked: true }));
    cells[1].filledAt = fresh;
    await page.locator('#importFileInput').setInputFiles({
      name: 'x.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'diloc-automator-preset', version: '2.1.2', opLap: 1, cells }))
    });
    await page.waitForFunction(() => getFilledCellCount() === 2);
    assert.match(await badge(page), /· 1 lama/);
    const exported = await page.evaluate(() => JSON.parse(buildExportArtifact().content).cells.slice(0, 2));
    assert.deepEqual(exported.map(c => c.filledAt), ['', fresh]);
  });
});

test('data dari HP lain membawa waktu isinya', async () => {
  await withEditor({ diloc_admin_mode_unlocked_v1: '1' }, async page => {
    const old = minutesAgo(120);
    const applied = await page.evaluate(filledAt => applyRemoteAdminSnapshot(
      'operator1',
      [{ index: 0, value: '9.5', filledAt }, { index: 1, value: '8.5', filledAt: new Date().toISOString() }],
      { exportedAt: 'x' }
    ), old);
    assert.equal(applied, true);
    assert.equal(await page.evaluate(() => currentFilledAt[currentParameters[0].id]), old);
    assert.match(await badge(page), /Terisi: 2 \/ 167 · 1 lama/);
  });
});
