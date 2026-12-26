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

const PIN = 'pin-tes';
const UNLOCKED = { diloc_admin_mode_unlocked_v1: '1', diloc_admin_auth_v1: 'refresh-ok' };
const pill = page => page.locator('#liveSyncText').innerText();

// Firebase ditiru dengan Rules baru: tulis tanpa token yang benar ditolak. Tidak ada request yang keluar.
async function withEditor(storage, fn, { denied = false, beforePatch } = {}) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, serviceWorkers: 'block' });
    const pushes = [];
    await ctx.route(/^https?:/, async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN) {
        const name = url.pathname === '/' ? 'index.html' : `public${url.pathname}`;
        const file = path.join(ROOT, name);
        return fs.existsSync(file)
          ? route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' })
          : route.fulfill({ status: 404 });
      }
      if (url.hostname === 'identitytoolkit.googleapis.com') {
        const { email, password } = req.postDataJSON();
        return email === 'diloc-editor@example.com' && password === PIN
          ? route.fulfill({ json: { idToken: 'token-ok', refreshToken: 'refresh-ok', expiresIn: '3600' } })
          : route.fulfill({ status: 400, json: { error: { message: 'INVALID_LOGIN_CREDENTIALS' } } });
      }
      if (url.hostname === 'securetoken.googleapis.com') {
        return new URLSearchParams(req.postData()).get('refresh_token') === 'refresh-ok'
          ? route.fulfill({ json: { id_token: 'token-ok', refresh_token: 'refresh-ok', expires_in: '3600' } })
          : route.fulfill({ status: 400, json: { error: { message: 'TOKEN_EXPIRED' } } });
      }
      if (req.method() === 'PATCH' && (denied || req.headers().authorization !== 'Bearer token-ok')) {
        return route.fulfill({ status: 403, json: {} });
      }
      if (url.pathname.includes('/diloc_master_parameter/') && req.method() === 'PATCH') {
        pushes.push(url.pathname);
        return route.fulfill({ json: {} });
      }
      if (url.pathname.includes('/diloc_admin_mode/')) {
        if (req.method() !== 'PATCH') return route.fulfill({ status: 404, json: {} });
        if (beforePatch && await beforePatch(req.postDataJSON()) === 'putus') return route.abort().catch(() => {});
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

const params = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/operator1.json'), 'utf8'));
const cellsOf = push => push.fields.cells.arrayValue.values.map(v => v.mapValue.fields);
const badge = page => page.locator('#filledCountBadge').innerText();

test('Live sync mengirim nilai, draft lama dengan checked tetap terbuka', async () => {
  await withEditor(UNLOCKED, async (page, pushes) => {
    const [idA, idB] = await page.evaluate(() => [0, 1].map(i => currentParameters[i].id));
    await page.evaluate(([key, values, checked]) => {
      localStorage.setItem(key, JSON.stringify({ values, checked, updatedAt: Date.now() }));
    }, [DRAFT_KEY, { [idA]: '10.5', [idB]: '20.5' }, { [idA]: true }]);
    await page.reload();
    await page.waitForFunction(() => getFilledCellCount() === 2);

    await page.locator(`#input_${idA}`).fill('11.5');
    await page.locator(`#input_${idA}`).blur();
    await page.waitForFunction(() => adminLiveSyncState === 'synced');
    assert.equal(await badge(page), 'Terisi: 2 / 167');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    if (process.env.PUSH_OUT) fs.writeFileSync(process.env.PUSH_OUT, JSON.stringify(pushes.at(-1)));

    const cells = cellsOf(pushes.at(-1));
    assert.equal(cells.length, params.length);
    assert.deepEqual(cells.slice(0, 3).map(c => c.value.stringValue), ['11.5', '20.5', '']);
    assert.deepEqual(Object.keys(cells[0]).sort(), ['equipment', 'index', 'tag', 'type', 'value']);

    await page.reload();
    await page.waitForFunction(() => getFilledCellCount() === 2);
    assert.equal(await page.locator(`#input_${idA}`).inputValue(), '11.5');
  });
});

test('mengosongkan satu-satunya sel menghapus draft', async () => {
  await withEditor({}, async page => {
    const input = page.locator('.excel-input[data-index="0"]');
    await input.fill('5');
    await input.fill('');
    await input.blur();
    assert.equal(await page.evaluate(k => localStorage.getItem(k), DRAFT_KEY), null);
  });
});

test('import JSON lama dengan checked, lalu export tanpa checked', async () => {
  await withEditor({}, async page => {
    const cells = params.map((_, index) => ({ index, value: index < 2 ? '7.5' : '', checked: true }));
    await page.locator('#importFileInput').setInputFiles({
      name: 'x.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'diloc-automator-preset', version: '2.1.2', opLap: 1, cells }))
    });
    await page.waitForFunction(() => getFilledCellCount() === 2);
    const exported = await page.evaluate(() => JSON.parse(buildExportArtifact().content).cells);
    assert.equal(exported.length, params.length);
    assert.deepEqual(exported.slice(0, 3).map(c => c.value), ['7.5', '7.5', '']);
    assert.ok(exported.every(c => !('checked' in c)));
  });
});

test('data dari HP lain diterapkan, data yang sama diabaikan', async () => {
  await withEditor(UNLOCKED, async page => {
    const apply = value => page.evaluate(v => applyRemoteAdminSnapshot(
      'operator1', [{ index: 0, value: v, checked: true }], { exportedAt: 'x' }
    ), value);
    assert.equal(await apply('9.5'), true);
    assert.equal(await page.locator('.excel-input[data-index="0"]').inputValue(), '9.5');
    assert.equal(await apply('9.5'), false);
  });
});

test('HP dengan PIN lama: diminta PIN baru, lalu antrean terkirim', async () => {
  await withEditor({ diloc_admin_mode_unlocked_v1: '1' }, async (page, pushes) => {
    assert.equal(await pill(page), 'Masukkan PIN');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-login.png') });
    const input = page.locator('.excel-input[data-index="0"]');
    await input.fill('33.5');
    await input.blur();
    await page.waitForFunction(() => hasPendingAdminRetry('operator1'));
    assert.equal(pushes.length, 0);

    await page.locator('#liveSyncPill').click();
    await page.locator('#adminPinInput').fill('pin-salah');
    await page.locator('#adminPinInput').press('Enter');
    await page.locator('#adminPinError.visible').waitFor();
    assert.equal(await page.locator('#adminPinError').innerText(), 'PIN salah.');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-pin.png') });

    await page.locator('#adminPinInput').fill(PIN);
    await page.locator('#adminPinInput').press('Enter');
    await page.waitForFunction(() => !hasPendingAdminRetry('operator1') && adminLiveSyncState === 'synced');
    assert.equal(cellsOf(pushes[0])[0].value.stringValue, '33.5');
    assert.equal(await pill(page), 'Live sync');
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(PIN));
  });
});

test('membuka Admin Mode dari awal lewat 5x ketuk logo', async () => {
  await withEditor({}, async (page, pushes) => {
    for (let i = 0; i < 5; i++) await page.locator('#appLogoTrigger').click();
    await page.locator('#adminPinInput').fill(PIN);
    await page.locator('#adminPinInput').press('Enter');
    await page.waitForFunction(() => adminLiveSyncState === 'synced');
    assert.equal(pushes.length, 1);
    await page.reload();
    await page.locator('.excel-input[data-index="0"]').waitFor();
    assert.equal(await pill(page), 'Live sync');
  });
});

test('sesi dicabut: kembali diminta PIN, data tidak hilang', async () => {
  await withEditor({ ...UNLOCKED, diloc_admin_auth_v1: 'dicabut' }, async (page, pushes) => {
    const input = page.locator('.excel-input[data-index="0"]');
    await input.fill('8.5');
    await input.blur();
    await page.waitForFunction(() => adminAuthIssue === 'login');
    await page.waitForFunction(() => hasPendingAdminRetry('operator1'));
    assert.equal(await pill(page), 'Masukkan PIN');
    assert.equal(pushes.length, 0);
  });
});

test('UID tidak ada di Rules: Sync ditolak dan antrean disimpan', async () => {
  await withEditor(UNLOCKED, async page => {
    const input = page.locator('.excel-input[data-index="0"]');
    await input.fill('8.5');
    await input.blur();
    await page.waitForFunction(() => adminAuthIssue === 'denied' && hasPendingAdminRetry('operator1'));
    assert.equal(await pill(page), 'Sync ditolak');
    await page.evaluate(() => processAdminRetryQueues());
    assert.equal(await page.evaluate(() => hasPendingAdminRetry('operator1')), true);
    assert.equal(await pill(page), 'Sync ditolak');
  }, { denied: true });
});

test('kiriman lama yang gagal belakangan tidak menimpa nilai baru', async () => {
  let isFirstPush = true;
  let releaseOld;
  const oldPush = new Promise(res => { releaseOld = res; });
  await withEditor(UNLOCKED, async (page, pushes) => {
    const input = page.locator('.excel-input[data-index="0"]');
    await page.waitForFunction(() => adminLiveSyncState !== 'syncing');
    await input.fill('1.5');
    await input.blur();
    await page.waitForFunction(() => adminInFlightPushCount === 1);
    await input.fill('2.5');
    await input.blur();
    await page.waitForFunction(() => adminLiveSyncState === 'synced');
    releaseOld();
    await page.waitForFunction(() => adminInFlightPushCount === 0);
    assert.equal(await page.evaluate(() => hasPendingAdminRetry('operator1')), false);
    await page.evaluate(() => processAdminRetryQueues());
    assert.equal(cellsOf(pushes.at(-1))[0].value.stringValue, '2.5');
    assert.equal(await pill(page), 'Live sync');
  }, {
    beforePatch: async push => {
      if (cellsOf(push)[0].value.stringValue !== '1.5' || !isFirstPush) return '';
      isFirstPush = false;
      await oldPush;
      return 'putus';
    }
  });
});

test('Push master meminta PIN dan membawa token', async () => {
  await withEditor({}, async (page, pushes) => {
    page.evaluate(() => handlePushMasterToFirestore());
    await page.getByRole('button', { name: 'Ya, Kirim Sekarang' }).click();
    await page.locator('#adminPinInput').fill(PIN);
    await page.locator('#adminPinInput').press('Enter');
    await page.waitForFunction(() => masterSyncStatus === 'synced' && !isPushingMaster);
    assert.equal(pushes.length, 3);
  });
});
