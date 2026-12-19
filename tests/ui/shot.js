// Dev helper: opens the app, optionally adds paths, and saves screenshots.
// usage: node tests/ui/shot.js <outDir> [paths...]
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
(async () => {
  const out = process.argv[2];
  const paths = process.argv.slice(3);
  fs.mkdirSync(out, { recursive: true });
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-ud-'));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, EXEMERGER_STUDIO_USERDATA: ud, EXEMERGER_STUDIO_MULTI: '1' },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.waitForSelector('body.ready', { state: 'attached', timeout: 8000 }).catch(async (e) => { console.log('ERRS', errors); await page.screenshot({ path: path.join(out, '00-fail.png') }); throw e; });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(out, '01-empty.png') });
  if (process.env.THEME) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, process.env.THEME);
  }
  if (paths.length) {
    await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: p }); }, paths);
    await page.click('#addFolder');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(out, '02-items.png') });
    await page.click('#toggleContents');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, '03-contents.png') });
    await page.click('#toggleContents');
    await page.click('#advBehavior summary');
    await page.evaluate(() => (document.querySelector('#settingsPane').scrollTop = 380));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, '04-settings.png') });
  }
  for (const v of ['batch', 'history', 'inspect', 'dotnet', 'settings']) {
    await page.click(`.rail-btn[data-view="${v}"]`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, `05-${v}.png`) });
  }
  console.log('errors:', JSON.stringify(errors));
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
