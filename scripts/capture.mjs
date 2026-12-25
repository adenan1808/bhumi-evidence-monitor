import { chromium } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TARGET_URL_OVERRIDE = (process.env.TARGET_URL || '').trim();
const TARGET_TYPE_OVERRIDE = (process.env.TARGET_TYPE || 'bhumi').trim();
const TARGETS_FILE = process.env.TARGETS_FILE || path.resolve('targets.json');
const OUTPUT_DIR = process.env.OUTPUT_DIR || path.resolve('evidence');
const USE_SYSTEM_CHROME = process.env.USE_SYSTEM_CHROME === '1';
const IGNORE_HTTPS_ERRORS = process.env.IGNORE_HTTPS_ERRORS === '1';
const WAIT_AFTER_APPLY_MS = Number(process.env.WAIT_AFTER_APPLY_MS || 10000);
const WAIT_AFTER_ANALISIS_MS = Number(process.env.WAIT_AFTER_ANALISIS_MS || 12000);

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
  const formatted = fmt.format(now); // YYYY-MM-DD HH:mm:ss
  return {
    isoUtc: now.toISOString(),
    wibText: `${formatted} WIB`,
    dateStamp: formatted.slice(0, 10),
    timeStamp: formatted.slice(11, 16).replace(':', '-'),
    fileStamp: formatted.replace(' ', '_').replaceAll(':', '-'),
  };
}

function sha256File(filePath) {
  const data = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function safeId(str) {
  return String(str || 'target')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'target';
}

function loadTargets() {
  if (TARGET_URL_OVERRIDE) {
    return [
      {
        id: 'manual-target',
        label: 'Manual Override',
        type: TARGET_TYPE_OVERRIDE,
        url: TARGET_URL_OVERRIDE,
        enabled: true,
      },
    ];
  }

  if (!fs.existsSync(TARGETS_FILE)) {
    throw new Error(`File konfigurasi target tidak ditemukan: ${TARGETS_FILE}`);
  }

  const raw = JSON.parse(fs.readFileSync(TARGETS_FILE, 'utf8'));
  const enabled = raw.filter((t) => t && t.enabled !== false && t.url);
  if (enabled.length === 0) {
    throw new Error('Tidak ada target aktif di targets.json');
  }
  return enabled.map((t, idx) => ({
    ...t,
    id: safeId(t.id || `target-${idx + 1}`),
    label: t.label || t.id || `Target ${idx + 1}`,
    type: (t.type || 'bhumi').toLowerCase(),
  }));
}

function listFilesRecursive(baseDir, currentDir = baseDir) {
  const results = [];
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(baseDir, full));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).replaceAll('\\', '/');
      results.push({ full, rel, bytes: fs.statSync(full).size });
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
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
    console.log(`  [SKIP] Layer "${label}" sudah terpilih.`);
    return;
  }

  await addBtn.waitFor({ state: 'visible', timeout: 10000 });
  await addBtn.click();
  await selectedBtn.waitFor({ state: 'visible', timeout: 10000 });
  console.log(`  [OK] Layer "${label}" ditambahkan.`);
}

async function captureBhumiTarget(browser, target, targetDir) {
  const started = jakartaTimestamp();
  const capturedApiResponses = [];
  const stepsLog = [];
  const logStep = (name, detail = '') => {
    stepsLog.push({ step: name, atUtc: new Date().toISOString(), detail });
    console.log(`  [STEP] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    ignoreHTTPSErrors: IGNORE_HTTPS_ERRORS,
  });

  const page = await context.newPage();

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

  try {
    await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    const finalUrl = page.url();
    logStep('open_url', finalUrl);

    // 1. Klik "Saya Setuju" pada modal Pernyataan
    const setujuBtn = page.getByRole('button', { name: 'Saya Setuju', exact: true });
    await setujuBtn.waitFor({ state: 'visible', timeout: 30000 });
    await setujuBtn.click();
    logStep('click_saya_setuju');

    // 2. Tunggu & klik "Lewati" pada modal "Selamat datang di Bhumi!"
    const lewatiBtn = page.getByRole('button', { name: 'Lewati', exact: true });
    try {
      await lewatiBtn.waitFor({ state: 'visible', timeout: 20000 });
      await lewatiBtn.click();
      await lewatiBtn.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
      logStep('click_lewati');
    } catch {
      logStep('skip_lewati_not_shown');
    }

    const modalBackdrop = page.locator('div.fixed.inset-0.bg-black\\/30, div.fixed.inset-0.bg-black\\/50').first();
    await modalBackdrop.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});

    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(targetDir, '01_peta_awal.png'), fullPage: false });
    logStep('screenshot_01_peta_awal');

    // 3. Klik tombol "Layers"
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

    await page.screenshot({ path: path.join(targetDir, '02_katalog_rtrw_dipilih.png'), fullPage: false });
    logStep('screenshot_02_katalog_rtrw_dipilih');

    // 6. Klik "Terapkan Pada Peta", lalu tutup modal katalog
    const applyBtn = page.getByRole('button', { name: 'Terapkan Pada Peta', exact: true });
    await applyBtn.waitFor({ state: 'visible', timeout: 10000 });
    await applyBtn.click();
    logStep('click_terapkan_pada_peta');

    await page.getByRole('button', { name: 'Kurangi Data', exact: true }).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    const catalogDialog = page.locator('[role="dialog"]').first();
    if (await catalogDialog.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(800);
    }
    if (await page.getByText(/Katalog\s*>\s*Rencana Tata Ruang/i).isVisible().catch(() => false)) {
      const closeBtn = page.locator('#headlessui-portal-root button').filter({ hasText: /^$/ }).first();
      await closeBtn.click({ timeout: 5000 }).catch(async () => {
        await page.mouse.click(50, 50);
      });
      await page.waitForTimeout(800);
    }
    await page.getByText(/Katalog\s*>\s*Rencana Tata Ruang/i).waitFor({ state: 'hidden', timeout: 10000 });
    logStep('close_catalog_modal');

    // 7. Tunggu tombol "Analisis Bidang" muncul dan klik
    const analisisBtn = page.getByRole('button', { name: /Analisis Bidang/i }).first();
    await analisisBtn.waitFor({ state: 'visible', timeout: 45000 });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(WAIT_AFTER_APPLY_MS);

    const bidangCardText = await analisisBtn
      .locator('xpath=ancestor::div[contains(., "Bidang Tanah")][1]')
      .innerText()
      .catch(() => '');

    await page.screenshot({ path: path.join(targetDir, '03_peta_rtrw_tombol_analisis.png'), fullPage: false });
    logStep('screenshot_03_peta_rtrw_tombol_analisis');

    await analisisBtn.click();
    logStep('click_analisis_bidang');

    await page.waitForTimeout(WAIT_AFTER_ANALISIS_MS);
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});

    const analisisModalText = await page.evaluate(() => {
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .modal, [class*="modal"]')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 150 && r.height > 100;
      });
      if (dialogs.length > 0) {
        return dialogs.map((d) => d.innerText.trim()).join('\n---\n').slice(0, 10000);
      }
      return document.body.innerText.trim().slice(0, 10000);
    });

    await page.screenshot({ path: path.join(targetDir, '04_analisis_bidang.png'), fullPage: false });
    logStep('screenshot_04_analisis_bidang');

    const finished = jakartaTimestamp();
    fs.writeFileSync(path.join(targetDir, 'api_responses.json'), JSON.stringify(capturedApiResponses, null, 2), 'utf8');
    fs.writeFileSync(
      path.join(targetDir, 'analisis_text.txt'),
      [
        `TARGET_ID: ${target.id}`,
        `TARGET_LABEL: ${target.label}`,
        `TARGET_URL: ${target.url}`,
        `FINAL_URL: ${finalUrl}`,
        `CAPTURED_UTC: ${finished.isoUtc}`,
        `CAPTURED_WIB: ${finished.wibText}`,
        '',
        '=== KARTU BIDANG TANAH ===',
        bidangCardText,
        '',
        '=== MODAL ANALISIS BIDANG ===',
        analisisModalText,
      ].join('\n'),
      'utf8'
    );

    return {
      id: target.id,
      label: target.label,
      type: target.type,
      targetUrl: target.url,
      finalUrl,
      status: 'success',
      startedUtc: started.isoUtc,
      startedWib: started.wibText,
      finishedUtc: finished.isoUtc,
      finishedWib: finished.wibText,
      steps: stepsLog,
      summaryText: analisisModalText.slice(0, 2000),
    };
  } catch (err) {
    await page.screenshot({ path: path.join(targetDir, 'error_state.png') }).catch(() => {});
    return {
      id: target.id,
      label: target.label,
      type: target.type,
      targetUrl: target.url,
      finalUrl: page.url(),
      status: 'error',
      error: err.message,
      startedUtc: started.isoUtc,
      startedWib: started.wibText,
      finishedUtc: new Date().toISOString(),
      finishedWib: jakartaTimestamp().wibText,
      steps: stepsLog,
    };
  } finally {
    await context.close();
  }
}

async function captureGenericTarget(browser, target, targetDir) {
  const started = jakartaTimestamp();
  const stepsLog = [];
  const logStep = (name, detail = '') => {
    stepsLog.push({ step: name, atUtc: new Date().toISOString(), detail });
    console.log(`  [STEP] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    ignoreHTTPSErrors: IGNORE_HTTPS_ERRORS,
  });

  const page = await context.newPage();

  try {
    const response = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    if (target.waitForSelector) {
      await page.locator(target.waitForSelector).first().waitFor({ state: 'visible', timeout: 20000 });
    }
    await page.waitForTimeout(Number(target.waitMs || 3000));
    const finalUrl = page.url();
    logStep('open_url', `${finalUrl} (HTTP ${response ? response.status() : 'N/A'})`);

    if (Array.isArray(target.hideSelectors) && target.hideSelectors.length > 0) {
      await page.addStyleTag({
        content: target.hideSelectors.map((s) => `${s} { visibility: hidden !important; }`).join('\n'),
      });
    }

    const fullPage = target.fullPage !== false;
    await page.screenshot({ path: path.join(targetDir, 'screenshot.png'), fullPage });
    logStep('screenshot_captured', fullPage ? 'fullPage' : 'viewport');

    const pageTitle = await page.title().catch(() => '');
    const bodyText = await page.evaluate(() => (document.body?.innerText || '').trim().slice(0, 20000));
    const finished = jakartaTimestamp();

    fs.writeFileSync(
      path.join(targetDir, 'page_text.txt'),
      [
        `TARGET_ID: ${target.id}`,
        `TARGET_LABEL: ${target.label}`,
        `TARGET_URL: ${target.url}`,
        `FINAL_URL: ${finalUrl}`,
        `HTTP_STATUS: ${response ? response.status() : 'N/A'}`,
        `PAGE_TITLE: ${pageTitle}`,
        `CAPTURED_UTC: ${finished.isoUtc}`,
        `CAPTURED_WIB: ${finished.wibText}`,
        '',
        '=== PAGE TEXT ===',
        bodyText,
      ].join('\n'),
      'utf8'
    );

    return {
      id: target.id,
      label: target.label,
      type: target.type,
      targetUrl: target.url,
      finalUrl,
      httpStatus: response ? response.status() : null,
      pageTitle,
      status: 'success',
      startedUtc: started.isoUtc,
      startedWib: started.wibText,
      finishedUtc: finished.isoUtc,
      finishedWib: finished.wibText,
      steps: stepsLog,
      summaryText: bodyText.slice(0, 1500),
    };
  } catch (err) {
    await page.screenshot({ path: path.join(targetDir, 'error_state.png') }).catch(() => {});
    return {
      id: target.id,
      label: target.label,
      type: target.type,
      targetUrl: target.url,
      finalUrl: page.url(),
      status: 'error',
      error: err.message,
      startedUtc: started.isoUtc,
      startedWib: started.wibText,
      finishedUtc: new Date().toISOString(),
      finishedWib: jakartaTimestamp().wibText,
      steps: stepsLog,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  const started = jakartaTimestamp();
  const targets = loadTargets();
  const singleTargetMode = targets.length === 1;

  // 1 folder per hari (contoh: evidence/2026-12-24)
  const dayDir = path.join(OUTPUT_DIR, started.dateStamp);
  fs.mkdirSync(dayDir, { recursive: true });

  console.log(`=== Daily Web Evidence Capture ===`);
  console.log(`Tanggal (WIB): ${started.dateStamp} (${started.wibText})`);
  console.log(`Total Target : ${targets.length}`);
  console.log(`Output Folder: ${dayDir}`);

  const launchOptions = {
    headless: true,
    ...(USE_SYSTEM_CHROME ? { channel: 'chrome' } : {}),
  };

  const browser = await chromium.launch(launchOptions);
  const results = [];
  const MAX_ATTEMPTS = Number(process.env.TARGET_MAX_ATTEMPTS || 2);

  try {
    for (const target of targets) {
      console.log(`\n--- [${target.type.toUpperCase()}] ${target.label} (${target.url}) ---`);
      const targetDir = singleTargetMode ? dayDir : path.join(dayDir, target.id);
      fs.mkdirSync(targetDir, { recursive: true });

      let result = null;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (attempt > 1) {
          console.log(`  [RETRY] Percobaan ulang ke-${attempt}/${MAX_ATTEMPTS} untuk ${target.label}...`);
          await new Promise((r) => setTimeout(r, 5000));
        }
        result =
          target.type === 'generic'
            ? await captureGenericTarget(browser, target, targetDir)
            : await captureBhumiTarget(browser, target, targetDir);

        result.attempts = attempt;
        if (result.status === 'success') {
          const errImg = path.join(targetDir, 'error_state.png');
          if (fs.existsSync(errImg)) fs.unlinkSync(errImg);
          break;
        }
        console.log(`  [WARN] Percobaan ${attempt} gagal untuk ${target.label}: ${result.error}`);
      }

      // Pada mode multi-target, buat manifest.json + SHA256SUMS.txt MANDIRI di dalam folder masing-masing target
      if (!singleTargetMode) {
        const targetFiles = listFilesRecursive(targetDir).map((f) => ({
          name: f.rel,
          bytes: f.bytes,
          sha256: sha256File(f.full),
        }));
        const targetManifest = {
          schemaVersion: '2.1',
          dateWib: started.dateStamp,
          ...result,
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
          files: targetFiles,
        };
        const targetManifestPath = path.join(targetDir, 'manifest.json');
        fs.writeFileSync(targetManifestPath, JSON.stringify(targetManifest, null, 2), 'utf8');

        const targetChecksums = targetFiles.map((f) => `${f.sha256}  ${f.name}`);
        targetChecksums.push(`${sha256File(targetManifestPath)}  manifest.json`);
        fs.writeFileSync(path.join(targetDir, 'SHA256SUMS.txt'), targetChecksums.join('\n') + '\n', 'utf8');
      }

      results.push(result);
      console.log(`  [${result.status.toUpperCase()}] ${target.label}${result.error ? `: ${result.error}` : ''}`);
    }
  } finally {
    await browser.close();
  }

  // Hitung hash semua file di dalam folder harian
  const preManifestFiles = listFilesRecursive(dayDir).map((f) => ({
    name: f.rel,
    bytes: f.bytes,
    sha256: sha256File(f.full),
  }));

  const successCount = results.filter((r) => r.status === 'success').length;
  const manifest = {
    schemaVersion: '2.0',
    dateWib: started.dateStamp,
    startedUtc: started.isoUtc,
    startedWib: started.wibText,
    finishedUtc: new Date().toISOString(),
    finishedWib: jakartaTimestamp().wibText,
    totalTargets: targets.length,
    succeededTargets: successCount,
    failedTargets: targets.length - successCount,
    layout: singleTargetMode ? 'single-target-flat-daily' : 'multi-target-grouped-daily',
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
    targets: results,
    files: preManifestFiles,
  };

  const manifestPath = path.join(dayDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  // Pada mode 1 target, simpan SHA256SUMS.txt langsung di root harian.
  // Pada mode multi-target, tiap folder target sudah memiliki SHA256SUMS.txt mandiri.
  if (singleTargetMode) {
    const checksumLines = preManifestFiles.map((f) => `${f.sha256}  ${f.name}`);
    checksumLines.push(`${sha256File(manifestPath)}  manifest.json`);
    fs.writeFileSync(path.join(dayDir, 'SHA256SUMS.txt'), checksumLines.join('\n') + '\n', 'utf8');
  }

  fs.writeFileSync(path.join(OUTPUT_DIR, 'latest_run_dir.txt'), dayDir, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'latest_date.txt'), started.dateStamp, 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'latest_time.txt'), started.timeStamp, 'utf8');

  console.log(`\n=== SELESAI ===`);
  console.log(`Sukses: ${successCount}/${targets.length}`);
  console.log(`Folder bukti harian: ${dayDir}`);

  if (successCount < targets.length) {
    console.log(`[WARN] Ada ${targets.length - successCount} target gagal hari ini.`);
    if (process.env.FAIL_ON_PARTIAL === '1' || successCount === 0) {
      process.exitCode = 1;
    }
  }
}

main();
