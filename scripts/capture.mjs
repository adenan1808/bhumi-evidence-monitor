import { chromium } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TARGET_URL = process.env.TARGET_URL || 'https://bhumi.atrbpn.go.id/shortlink?id=ad6z9f2';
const OUTPUT_DIR = process.env.OUTPUT_DIR || path.resolve('evidence');
const USE_SYSTEM_CHROME = process.env.USE_SYSTEM_CHROME === '1';
const IGNORE_HTTPS_ERRORS = process.env.IGNORE_HTTPS_ERRORS === '1';
const WAIT_AFTER_APPLY_MS = Number(process.env.WAIT_AFTER_APPLY_MS || 8000);
const WAIT_AFTER_ANALISIS_MS = Number(process.env.WAIT_AFTER_ANALISIS_MS || 10000);

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function jakartaTimestamp() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return {
    isoUtc: now.toISOString(),
    wibText: `${fmt.format(now)} WIB`,
    dateStamp: fmt.format(now).slice(0, 10),
    fileStamp: fmt.format(now).replace(' ', '_').replaceAll(':', '-'),
  };
}

function sha256File(filePath) {
  const data = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

async function addCatalogLayer(page, headingPattern, label) {
  const heading = page.locator('h5', { hasText: headingPattern }).first();
  await heading.waitFor({ state: 'visible', timeout: 20000 });

  const card = heading.locator(
    'xpath=ancestor::div[.//button[contains(normalize-space(.), "Tambah Data") or contains(normalize-space(.), "Data Dipilih") or contains(normalize-space(.), "Kurangi Data")]][1]'
  );

  const addBtn = card.getByRole('button', { name: 'Tambah Data', exact: true });
  const selectedBtn = card.getByRole('button', { name: /Data Dipilih|Kurangi Data/i });

  if (await selectedBtn.isVisible().catch(() => false)) {
    console.log(`[SKIP] Layer "${label}" sudah terpilih.`);
    return;
  }

  await addBtn.waitFor({ state: 'visible', timeout: 10000 });
  await addBtn.click();
  await selectedBtn.waitFor({ state: 'visible', timeout: 10000 });
  console.log(`[OK] Layer "${label}" ditambahkan.`);
}

async function main() {
  const started = jakartaTimestamp();
  const runDir = path.join(OUTPUT_DIR, started.fileStamp);
  fs.mkdirSync(runDir, { recursive: true });

  console.log(`=== BHUMI Evidence Capture ===`);
  console.log(`Target URL : ${TARGET_URL}`);
  console.log(`Waktu (UTC): ${started.isoUtc}`);
  console.log(`Waktu (WIB): ${started.wibText}`);
  console.log(`Output Dir : ${runDir}`);

  const capturedApiResponses = [];

  const launchOptions = {
    headless: true,
    ...(USE_SYSTEM_CHROME ? { channel: 'chrome' } : {}),
  };

  const browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    ignoreHTTPSErrors: IGNORE_HTTPS_ERRORS,
  });

  const page = await context.newPage();

  // Rekam respons JSON penting (data bidang / analisis tata ruang) sebagai bukti pendamping
  page.on('response', async (res) => {
    try {
      const url = res.url();
      const ct = res.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      if (!/bhumi\.atrbpn\.go\.id|atrbpn\.go\.id/i.test(url)) return;
      if (/\/expapi\/(loginApi|auth-ticket|access-token)/i.test(url)) return;
      const bodyText = await res.text();
      if (bodyText.length > 0 && bodyText.length < 500_000) {
        capturedApiResponses.push({
          url,
          status: res.status(),
          recordedAtUtc: new Date().toISOString(),
          bodySha256: sha256Text(bodyText),
          bodyPreview: bodyText.slice(0, 5000),
          isFull: bodyText.length <= 5000,
        });
      }
    } catch {
      // Abaikan response stream yang gagal dibaca
    }
  });

  let finalUrl = TARGET_URL;
  let analisisModalText = '';
  let bidangCardText = '';
  let stepsLog = [];

  const logStep = (name, detail = '') => {
    const entry = { step: name, atUtc: new Date().toISOString(), detail };
    stepsLog.push(entry);
    console.log(`[STEP] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  try {
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    finalUrl = page.url();
    logStep('open_url', finalUrl);

    // 1. Klik "Saya Setuju" pada modal Pernyataan
    const setujuBtn = page.getByRole('button', { name: 'Saya Setuju', exact: true });
    await setujuBtn.waitFor({ state: 'visible', timeout: 30000 });
    await setujuBtn.click();
    logStep('click_saya_setuju');

    // 2. Tunggu & klik "Lewati" pada modal "Selamat datang di Bhumi!"
    // Penting: pakai waitFor() (bukan isVisible()) karena isVisible() langsung mengembalikan hasil tanpa menunggu.
    const lewatiBtn = page.getByRole('button', { name: 'Lewati', exact: true });
    try {
      await lewatiBtn.waitFor({ state: 'visible', timeout: 20000 });
      await lewatiBtn.click();
      await lewatiBtn.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
      logStep('click_lewati');
    } catch {
      logStep('skip_lewati_not_shown');
    }

    // Pastikan backdrop modal (jika masih ada) sudah hilang sebelum klik Layers
    const modalBackdrop = page.locator('div.fixed.inset-0.bg-black\\/30, div.fixed.inset-0.bg-black\\/50').first();
    await modalBackdrop.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});

    // Simpan screenshot kondisi awal peta sebelum tambah layer RTRW
    await page.waitForTimeout(1500);
    const beforeLayersPath = path.join(runDir, '01_peta_awal.png');
    await page.screenshot({ path: beforeLayersPath, fullPage: false });
    logStep('screenshot_01_peta_awal');

    // 3. Klik tombol "Layers" (jika modal Lewati telat muncul, tangani lagi sekali)
    if (await lewatiBtn.isVisible().catch(() => false)) {
      await lewatiBtn.click();
      await modalBackdrop.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
      logStep('click_lewati_late');
    }
    const layersBtn = page.getByRole('button', { name: /Layers/i }).first();
    await layersBtn.waitFor({ state: 'visible', timeout: 15000 });
    await layersBtn.click();
    logStep('click_layers');

    // 4. Klik folder "Rencana Tata Ruang"
    const rtrFolder = page.getByText('Rencana Tata Ruang', { exact: true }).first();
    await rtrFolder.waitFor({ state: 'visible', timeout: 15000 });
    await rtrFolder.click();
    logStep('open_rencana_tata_ruang');

    // 5. Tambahkan kedua layer RTRW
    await addCatalogLayer(page, /RTRW Kab\/Kota/i, 'RTRW Kab/Kota');
    logStep('add_rtrw_kab_kota');

    await addCatalogLayer(page, /RTRW Provinsi/i, 'RTRW Provinsi');
    logStep('add_rtrw_provinsi');

    const catalogProofPath = path.join(runDir, '02_katalog_rtrw_dipilih.png');
    await page.screenshot({ path: catalogProofPath, fullPage: false });
    logStep('screenshot_02_katalog_rtrw_dipilih');

    // 6. Klik "Terapkan Pada Peta"
    const applyBtn = page.getByRole('button', { name: 'Terapkan Pada Peta', exact: true });
    await applyBtn.waitFor({ state: 'visible', timeout: 10000 });
    await applyBtn.click();
    logStep('click_terapkan_pada_peta');

    // Tunggu layer diterapkan (tombol "Kurangi Data" muncul), lalu tutup modal katalog
    await page.getByRole('button', { name: 'Kurangi Data', exact: true }).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    const catalogDialog = page.locator('[role="dialog"]').first();
    if (await catalogDialog.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(800);
    }
    if (await page.getByText(/Katalog\s*>\s*Rencana Tata Ruang/i).isVisible().catch(() => false)) {
      // Fallback: klik tombol X di kanan atas modal katalog
      const closeBtn = page.locator('#headlessui-portal-root button').filter({ hasText: /^$/ }).first();
      await closeBtn.click({ timeout: 5000 }).catch(async () => {
        await page.mouse.click(50, 50);
      });
      await page.waitForTimeout(800);
    }
    await page.getByText(/Katalog\s*>\s*Rencana Tata Ruang/i).waitFor({ state: 'hidden', timeout: 10000 });
    logStep('close_catalog_modal');

    // Tunggu layer peta dimuat sampai tombol "Analisis Bidang" muncul
    const analisisBtn = page.getByRole('button', { name: /Analisis Bidang/i }).first();
    await analisisBtn.waitFor({ state: 'visible', timeout: 45000 });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(WAIT_AFTER_APPLY_MS);

    // Catat teks kartu Bidang Tanah
    bidangCardText = await analisisBtn
      .locator('xpath=ancestor::div[contains(., "Bidang Tanah")][1]')
      .innerText()
      .catch(() => '');

    const mapWithBtnPath = path.join(runDir, '03_peta_rtrw_tombol_analisis.png');
    await page.screenshot({ path: mapWithBtnPath, fullPage: false });
    logStep('screenshot_03_peta_rtrw_tombol_analisis');

    // 7. Klik "Analisis Bidang"
    await analisisBtn.click();
    logStep('click_analisis_bidang');

    // Tunggu modal / panel analisis bidang tampil dan selesai loading
    await page.waitForTimeout(WAIT_AFTER_ANALISIS_MS);
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});

    // Ambil teks modal/dialog yang terlihat (jika ada) untuk memudahkan deteksi perubahan
    analisisModalText = await page.evaluate(() => {
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .modal, [class*="modal"]')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 150 && r.height > 100;
      });
      if (dialogs.length > 0) {
        return dialogs.map((d) => d.innerText.trim()).join('\n---\n').slice(0, 10000);
      }
      return document.body.innerText.trim().slice(0, 10000);
    });

    // Screenshot utama hasil akhir
    const finalScreenshotPath = path.join(runDir, '04_analisis_bidang.png');
    await page.screenshot({ path: finalScreenshotPath, fullPage: false });
    logStep('screenshot_04_analisis_bidang');

    // Simpan data jaringan & teks
    const apiLogPath = path.join(runDir, 'api_responses.json');
    fs.writeFileSync(apiLogPath, JSON.stringify(capturedApiResponses, null, 2), 'utf8');

    const textExtractPath = path.join(runDir, 'analisis_text.txt');
    fs.writeFileSync(
      textExtractPath,
      [
        `TARGET_URL: ${TARGET_URL}`,
        `FINAL_URL: ${finalUrl}`,
        `CAPTURED_UTC: ${new Date().toISOString()}`,
        `CAPTURED_WIB: ${jakartaTimestamp().wibText}`,
        '',
        '=== KARTU BIDANG TANAH ===',
        bidangCardText,
        '',
        '=== MODAL ANALISIS BIDANG ===',
        analisisModalText,
      ].join('\n'),
      'utf8'
    );

    // Buat manifest bukti + hash SHA-256 setiap file
    const files = fs
      .readdirSync(runDir)
      .filter((f) => fs.statSync(path.join(runDir, f)).isFile())
      .sort()
      .map((name) => {
        const full = path.join(runDir, name);
        const stat = fs.statSync(full);
        return {
          name,
          bytes: stat.size,
          sha256: sha256File(full),
        };
      });

    const manifest = {
      schemaVersion: '1.0',
      targetUrl: TARGET_URL,
      finalUrl,
      startedUtc: started.isoUtc,
      startedWib: started.wibText,
      finishedUtc: new Date().toISOString(),
      finishedWib: jakartaTimestamp().wibText,
      github: {
        repository: process.env.GITHUB_REPOSITORY || null,
        runId: process.env.GITHUB_RUN_ID || null,
        runAttempt: process.env.GITHUB_RUN_ATTEMPT || null,
        sha: process.env.GITHUB_SHA || null,
        workflow: process.env.GITHUB_WORKFLOW || null,
        runUrl:
          process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
            ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
            : null,
      },
      ignoreHttpsErrors: IGNORE_HTTPS_ERRORS,
      steps: stepsLog,
      files,
    };

    const manifestPath = path.join(runDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // File SHA256SUMS standar untuk verifikasi mudah & RFC 3161 timestamping
    const checksumLines = files.map((f) => `${f.sha256}  ${f.name}`);
    checksumLines.push(`${sha256File(manifestPath)}  manifest.json`);
    const sumsPath = path.join(runDir, 'SHA256SUMS.txt');
    fs.writeFileSync(sumsPath, checksumLines.join('\n') + '\n', 'utf8');

    // Simpan pointer direktori run terbaru untuk langkah workflow berikutnya
    fs.writeFileSync(path.join(OUTPUT_DIR, 'latest_run_dir.txt'), runDir, 'utf8');

    console.log('\n=== SELESAI ===');
    console.log(`Bukti tersimpan di: ${runDir}`);
    console.log(`Total file: ${files.length + 2}`);
  } catch (err) {
    const errPath = path.join(runDir, 'error_state.png');
    await page.screenshot({ path: errPath }).catch(() => {});
    console.error('[ERROR]', err);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
