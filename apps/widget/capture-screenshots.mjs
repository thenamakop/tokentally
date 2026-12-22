import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '../../docs/assets');
const port = 1421;
const baseUrl = `http://localhost:${port}`;

fs.mkdirSync(outDir, { recursive: true });

const server = spawn(
  'node',
  ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort'],
  {
    cwd: __dirname,
    env: { ...process.env, VITE_MOCK: '1' },
    shell: true,
    stdio: 'pipe',
  }
);

const waitForServer = async () => {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(baseUrl);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Vite dev server did not start');
};

try {
  await waitForServer();
  const browser = await chromium.launch({ headless: true });
  // the real window sizes (tauri.conf.json): popover 380x720, pill 320x48
  const ctx = await browser.newContext({
    viewport: { width: 380, height: 720 },
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  const grab = async (url, testId) => {
    await page.goto(url);
    const el = page.getByTestId(testId);
    await el.waitFor();
    await page.evaluate(() => document.fonts.ready);
    return el.screenshot({ omitBackground: true });
  };

  // 1-2. Popover heroes, dark and light, with the design reference's figures (mock=design)
  for (const theme of ['dark', 'light']) {
    const buf = await grab(`${baseUrl}/?view=popover&mock=design&theme=${theme}`, 'popover-root');
    fs.writeFileSync(path.join(outDir, `hero-widget-${theme}.png`), buf);
  }

  // 3. Pill states: calm (49/46), past warning (65/54), past critical (88/96), in both themes
  await page.setViewportSize({ width: 320, height: 48 });
  const states = [
    ['calm', 'design'],
    ['past warning', 'warn'],
    ['past critical', 'crit'],
  ];
  const cols = [];
  for (const [theme, bg, fg] of [
    ['dark', '#2A2620', '#BDB4A4'],
    ['light', '#EDE8DD', '#4A4337'],
  ]) {
    const rows = [];
    for (const [caption, mock] of states) {
      const buf = await grab(`${baseUrl}/?view=pill&mock=${mock}&theme=${theme}`, 'pill-root');
      rows.push(
        `<div style="display:flex;flex-direction:column;gap:8px"><span>pill · ${caption}</span><img src="data:image/png;base64,${buf.toString('base64')}" style="width:320px;display:block" /></div>`
      );
    }
    cols.push(
      `<div style="background:${bg};color:${fg};padding:32px 36px;display:flex;flex-direction:column;gap:22px">${rows.join('')}</div>`
    );
  }
  await page.setViewportSize({ width: 784, height: 300 });
  await page.setContent(
    `<html><body style="margin:0;font:11px/1.4 ui-monospace,Consolas,monospace;letter-spacing:0.08em;text-transform:uppercase"><div id="strip" style="display:inline-grid;grid-template-columns:1fr 1fr">${cols.join('')}</div></body></html>`
  );
  await page.locator('#strip').screenshot({ path: path.join(outDir, 'widget-states.png') });

  await browser.close();
  console.log('Captured hero-widget-dark.png, hero-widget-light.png, widget-states.png');
} finally {
  // shell: true runs vite under cmd.exe; killing only the shell leaves vite holding the script open
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F']);
  else server.kill();
}
