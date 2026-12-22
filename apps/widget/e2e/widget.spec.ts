import { type Page, expect, test } from '@playwright/test';

const ACCENT = 'rgb(212, 245, 66)';
const WARN = 'rgb(255, 178, 56)';
const CRIT = 'rgb(255, 106, 77)';

const filledTickColor = (page: Page, meter: string) =>
  page
    .getByTestId(meter)
    .locator('.tick[data-on="true"]')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);

test.describe('TokenTally Widget', () => {
  test('renders the popover: limits, receipt, projects, footer, no overflow or console errors', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.setViewportSize({ width: 380, height: 720 });
    await page.goto('/?view=popover&mock=subscription&theme=dark');

    await expect(page.locator('h1')).toHaveText('tokentally');
    await expect(page.getByTestId('limit-5h')).toContainText('23%');
    await expect(page.getByTestId('limit-wk')).toContainText('41%');
    await expect(page.getByRole('button', { name: 'today', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('button', { name: 'this week', exact: true })).toBeVisible();
    await expect(page.getByTestId('value-line')).toHaveText(/^≈ \$\d+\.\d{2,4}$/);
    await expect(page.getByText('claude_usage_tracker')).toBeVisible();
    await expect(page.getByText('all transcripts')).toBeVisible();
    await expect(page.getByTestId('gateway-count')).toHaveText('2 gateway sessions · not in value');

    const overflow = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="popover-root"]') as HTMLElement;
      return { sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight };
    });
    expect(overflow.sw).toBeLessThanOrEqual(overflow.cw);
    expect(overflow.sh).toBeLessThanOrEqual(overflow.ch);
    expect(errors).toEqual([]);
  });

  test('tally meter fills round(pct/5) ticks: 49% is 10 ticks, two slashed groups', async ({
    page,
  }) => {
    await page.goto('/?view=popover&mock=design&theme=dark');
    const meter = page.getByTestId('limit-5h-meter');
    await expect(meter).toHaveAttribute('data-filled', '10');
    // two full groups: 8 drawn ticks plus 2 slashes = 10 counted
    await expect(meter.locator('.tick[data-on="true"]')).toHaveCount(8);
    await expect(meter.locator('.slash')).toHaveCount(2);
    await expect(meter).toHaveAttribute('aria-hidden', 'true');
    // 46% rounds to 9: one slashed group and four ticks
    await expect(page.getByTestId('limit-wk-meter')).toHaveAttribute('data-filled', '9');
    await expect(page.getByTestId('limit-wk-meter').locator('.slash')).toHaveCount(1);
  });

  test('receipt shows the ≈ value line, footnote and number formats', async ({ page }) => {
    await page.goto('/?view=popover&mock=design&theme=dark');
    await expect(page.getByTestId('value-line')).toHaveText('≈ $42.65');
    await expect(page.getByTestId('receipt')).toContainText('165.6M');
    await expect(page.getByTestId('receipt')).toContainText('637k');
    await expect(page.getByTestId('receipt')).toContainText('agent 3m');
    await expect(page.getByTestId('footnote')).toHaveText(
      'what this usage would cost at API prices. on a subscription you pay a flat fee instead. agent time counts turns logged since the tokentally plugin was installed.'
    );
    await expect(page.getByText('1.50B')).toBeVisible();
    await expect(page.getByTestId('receipt-stub')).toContainText(
      /^today · [a-z]{3} \d{1,2} [a-z]{3}/
    );
    await page.getByRole('button', { name: 'this week', exact: true }).click();
    await expect(page.getByTestId('receipt-stub')).toContainText(/^week \d{1,2} · since mon/);
  });

  test('renders the pill transparently with two 10-tick meters', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 48 });
    await page.goto('/?view=pill&mock=design&theme=dark');

    await expect(page.getByTestId('pill-5h')).toHaveText(/5h\s*49%/);
    await expect(page.getByTestId('pill-wk')).toHaveText(/wk\s*46%/);
    await expect(page.getByTestId('pill-5h-meter')).toHaveAttribute('data-filled', '5');
    await expect(page.getByTestId('pill-5h-meter').locator('.tick')).toHaveCount(8);

    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bodyBg).toBe('rgba(0, 0, 0, 0)');
  });

  test('pill keeps its own width, so the window can be fitted to it', async ({ page }) => {
    const pillWidth = async (windowWidth: number) => {
      await page.setViewportSize({ width: windowWidth, height: 48 });
      await page.goto('/?view=pill&mock=design&theme=dark');
      // load the web fonts outright: fonts.ready can resolve before they start loading
      return page.getByTestId('pill').evaluate(async (el) => {
        await Promise.all([...document.fonts].map((font) => font.load()));
        return el.getBoundingClientRect().width;
      });
    };
    const wide = await pillWidth(320);
    expect(wide).toBeLessThan(316);
    // a window fitted to "--" must not squeeze the pill once it reads "100%"
    expect(await pillWidth(200)).toBe(wide);
  });

  test('applies accent, amber and red threshold colours', async ({ page }) => {
    await page.goto('/?view=popover&mock=subscription&theme=dark');
    const ok = await filledTickColor(page, 'limit-5h-meter');
    await page.goto('/?view=popover&mock=warn&theme=dark');
    const warn = await filledTickColor(page, 'limit-5h-meter');
    await page.goto('/?view=popover&mock=crit&theme=dark');
    const crit = await filledTickColor(page, 'limit-5h-meter');

    expect(ok).toBe(ACCENT);
    expect(warn).toBe(WARN);
    expect(crit).toBe(CRIT);
  });

  test('light theme uses the paper tokens', async ({ page }) => {
    await page.goto('/?view=popover&mock=design&theme=light');
    const bg = await page
      .getByTestId('popover-root')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).toBe('rgb(244, 240, 230)');
    expect(await filledTickColor(page, 'limit-5h-meter')).toBe('rgb(77, 124, 15)');
  });

  test('reduced motion: meter ticks do not animate', async ({ page }) => {
    const duration = () =>
      page
        .getByTestId('limit-5h-meter')
        .locator('.tick')
        .first()
        .evaluate((el) => getComputedStyle(el).transitionDuration);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/?view=popover&mock=design&theme=dark');
    expect(await duration()).toBe('0.18s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await duration()).toBe('0s');
  });

  test('threshold fields can be cleared and retyped, and save only on blur or Enter', async ({
    page,
  }) => {
    await page.goto('/?view=popover&mock=subscription&theme=dark');
    await page.getByTestId('settings-btn').click();
    const crit = page.getByTestId('crit-input');
    const saved = () =>
      page.evaluate(() =>
        Object.values(localStorage).map((v) => JSON.parse(v).critThreshold as number)
      );

    await crit.click();
    await crit.press('End');
    await crit.press('Backspace');
    await crit.press('Backspace');
    await expect(crit).toHaveValue('');
    await crit.pressSequentially('75');
    await expect(crit).toHaveValue('75');
    await page.waitForTimeout(100); // a save lands a few ms after the event
    expect(await saved()).toEqual([]); // the 7 on the way to 75 was never saved
    await crit.press('Enter');
    await expect.poll(saved).toEqual([75]);

    // the spinner arrows still step
    await crit.press('ArrowUp');
    await expect(crit).toHaveValue('76');
    await crit.blur();
    await expect.poll(saved).toEqual([76]);

    // left empty: the last saved number comes back; out of range: clamped
    await crit.fill('');
    await crit.blur();
    await expect(crit).toHaveValue('76');
    await crit.fill('150');
    await crit.blur();
    await expect(crit).toHaveValue('100');
    await crit.fill('0');
    await page.getByTestId('settings-done').click();
    await expect.poll(saved).toEqual([1]);
  });

  test('a press on the pill is a click unless the mouse moves, then it is a drag', async ({
    page,
  }) => {
    await page.goto('/?view=pill&mock=design');
    // Tauri starts a drag on every press on such an element, so the click would never arrive
    await expect(page.locator('[data-tauri-drag-region]')).toHaveCount(0);
    const calls = () => page.locator('html').getAttribute('data-mock-calls');
    const box = (await page.getByTestId('pill').boundingBox()) as { x: number; y: number };
    const press = async (dx: number) => {
      await page.mouse.move(box.x + 60, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + 60 + dx, box.y + 20, { steps: 4 });
      await page.mouse.up();
    };
    await press(0);
    await expect.poll(calls).toBe('showPopover');
    await press(3); // a shaky hand
    await expect.poll(calls).toBe('showPopover showPopover');
    await press(40);
    await expect.poll(calls).toBe('showPopover showPopover startPillDrag');
  });

  test('the settings page shows where the data really is, and a long path stays inside the footer', async ({
    page,
  }) => {
    const dir = 'D:\\backups\\claude\\a-rather-long-folder-name\\tokentally-data-2026';
    for (const [query, shown] of [
      ['', '~/.tokentally'],
      [`&dataDir=${encodeURIComponent(dir)}`, dir],
    ]) {
      await page.goto(`/?view=popover&mock=design${query}`);
      await page.getByTestId('settings-btn').click();
      const line = page.getByTestId('data-dir');
      await expect(line).toHaveText(`data in ${shown}`);
      await expect(line).toHaveAttribute('title', shown);
      const foot = await page
        .locator('.settings-foot')
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(foot).toBeLessThanOrEqual(0);
    }
  });

  test('settings stay in sync between the popover and the pill', async ({ page, context }) => {
    await page.goto('/?view=popover&mock=warn');
    const pill = await context.newPage();
    await pill.goto('/?view=pill&mock=warn');
    const pillRoot = pill.getByTestId('pill-root');
    const pillPct = pill.getByTestId('pill-5h').locator('.pill-pct');
    await expect(pillRoot).toHaveAttribute('data-theme', 'dark');
    await expect(pillPct).toHaveAttribute('data-tone', 'warn'); // 65%

    // the header button changes a setting outside the settings panel; the panel must show it
    await page.getByRole('button', { name: 'Show floating pill' }).click();
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('pill-toggle')).not.toBeChecked();

    // theme and thresholds reach the pill, and saving them does not undo the header button
    await page.getByRole('button', { name: 'light', exact: true }).click();
    await expect(pillRoot).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('crit-input').fill('60');
    await page.getByTestId('crit-input').press('Enter');
    await expect(pillPct).toHaveAttribute('data-tone', 'crit');
    await expect(page.getByTestId('pill-toggle')).not.toBeChecked();
  });

  test('handles gateway (--), reset (0% reset), stale label, and settings updates', async ({
    page,
  }) => {
    await page.goto('/?view=popover&mock=gateway&theme=dark');
    await expect(page.getByTestId('limit-5h')).toContainText('--');
    await expect(page.getByTestId('limit-5h')).toContainText('no limit data');
    await expect(page.getByTestId('limit-wk')).toContainText('--');

    await page.goto('/?view=popover&mock=reset&theme=dark');
    await expect(page.getByTestId('limit-5h')).toContainText('0%');
    await expect(page.getByTestId('limit-5h')).toContainText('reset');

    await page.goto('/?view=popover&mock=stale&theme=dark');
    await expect(page.getByTestId('reading-age')).toContainText('stale');

    await page.goto('/?view=popover&mock=subscription&theme=dark');
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('settings-panel')).toBeVisible();
    await expect(page.getByTestId('settings-panel')).toContainText(
      'when a window turns red, again at 95%, and when it resets'
    );
    await page.getByTestId('crit-input').fill('96');
    await page.getByTestId('crit-input').press('Enter');
    await expect(page.getByTestId('settings-panel')).toContainText(
      'at 95% and when a window resets'
    );
    await page.getByTestId('crit-input').fill('80');
    await page.getByTestId('warn-input').fill('20');
    await page.getByTestId('settings-done').click();
    expect(await filledTickColor(page, 'limit-5h-meter')).toBe(WARN);
  });
});
