import { expect, test, type Page } from '@playwright/test';

async function resetDemoSession(page: Page, mode: 'STL' | 'ASTF' = 'STL') {
  const headers = { 'Content-Type': 'application/json', 'X-TRex-Workbench': '1' };
  await page.request.post('/api/stop', { headers, data: {} }).catch(() => {});
  await page.request.post('/api/release', { headers, data: {} }).catch(() => {});
  await page.request.post('/api/connect', {
    headers,
    data: { driver: 'demo', mode },
  });
}

test.describe('TRex Workbench UI (synthetic demo)', () => {
  test.beforeEach(async ({ page }) => {
    await resetDemoSession(page, 'STL');
    await page.goto('/');
    await expect(page.locator('.source-chip').getByText('SYNTHETIC DEMO', { exact: true })).toBeVisible();
  });

  test('inline row editing, independent stream state, dynamic port list, add/duplicate/remove', async ({
    page,
  }) => {
    // Acquire linked ports P0 and P1
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    await expect(page.getByRole('button', { name: /Ports acquired/i })).toBeVisible();

    // Row 1 editor starts expanded directly below row 1
    const firstRowBtn = page.locator('.stream-name', { hasText: 'UDP / client to server' });
    await expect(firstRowBtn).toHaveAttribute('aria-expanded', 'true');
    const editor = page.locator('.inline-editor');
    await expect(editor).toBeVisible();

    // Dynamic port list reflects engine ports (P0..P3 with link/selection tags)
    const txPortSelect = editor.getByLabel('Transmit port');
    await expect(txPortSelect.locator('option')).toHaveCount(4);
    await expect(txPortSelect.locator('option').first()).toContainText('P0 (UP)');

    // Edit row 1 name and rate
    const nameInput = editor.getByLabel('Traffic item name');
    await nameInput.fill('Upstream UDP 512B');
    await editor.getByLabel('Frame size (B)').fill('512');
    await editor.getByLabel('Stream rate').fill('2500');

    // Switch to row 2 — verify row 1 kept its independent edits and editor moved under row 2
    const secondRowBtn = page.locator('.stream-name', { hasText: 'UDP / server to client' });
    await secondRowBtn.click();
    await expect(secondRowBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(firstRowBtn).toHaveCount(0); // renamed!
    await expect(page.locator('.stream-name', { hasText: 'Upstream UDP 512B' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(editor.getByLabel('Traffic item name')).toHaveValue('UDP / server to client');
    await expect(editor.getByLabel('Frame size (B)')).toHaveValue('128');

    // Add a 3rd stream, duplicate it, then remove the duplicate via per-row trash icon
    await page.getByRole('button', { name: /Add stream/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(3);
    await page.getByRole('button', { name: /Duplicate Stream 3/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(4);
    await page.getByRole('button', { name: /Remove Stream 3 \(copy\)/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(3);

    // Toggle enable checkbox off for Stream 3
    await page.getByLabel('Enable Stream 3').uncheck();
    await expect(page.getByText('02 · TRAFFIC MATRIX (2/3 ENABLED)')).toBeVisible();
  });

  test('client-side validation blocks unsafe management IPs and duplicate PG IDs', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    const editor = page.locator('.inline-editor');

    // Entering 192.168/16 shows inline validation error and disables Compile
    await editor.getByLabel('Source IPv4').fill('192.168.12.50');
    await expect(editor.getByText(/192\.168\/16 management networks/i).first()).toBeVisible();
    await expect(editor.getByRole('button', { name: /Compile 2 streams/i })).toBeDisabled();

    // Fix IP, then provoke duplicate PG ID
    await editor.getByLabel('Source IPv4').fill('10.0.0.2');
    await editor.getByLabel('PG ID').fill('1002');
    await expect(editor.getByText(/Duplicate PG ID 1002/i).first()).toBeVisible();
    await expect(editor.getByRole('button', { name: /Compile 2 streams/i })).toBeDisabled();

    // Restore valid PG ID -> Compile succeeds
    await editor.getByLabel('PG ID').fill('1001');
    await editor.getByRole('button', { name: /Compile 2 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
  });

  test('timed STL run, Escape cancels modal, live stats & raw JSON inspection, continuous Stop', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();

    // Set 1s timed duration
    await page.getByLabel('Duration (seconds)').fill('1');
    await page.locator('.inline-editor').getByRole('button', { name: /Compile 2 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');

    // Arm and open confirmation modal, test Escape closes it without starting
    await page.getByLabel(/Arm this synthetic demo run/i).check();
    await page.locator('.run-panel').getByRole('button', { name: /Start STL run/i }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    // Start for real
    await page.locator('.run-panel').getByRole('button', { name: /Start STL run/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Start run$/i }).click();
    await expect(page.getByText(/Completed duration · synthetic result/i)).toBeVisible({
      timeout: 10_000,
    });

    // Switch to Stream / PG statistics and inspect raw payload inline
    const statsPanel = page.locator('.stats-panel');
    await statsPanel.getByRole('tab', { name: /Stream \/ PG/i }).click();
    await expect(statsPanel.locator('tbody tr')).toHaveCount(2);
    await statsPanel.getByRole('button', { name: /^Inspect$/i }).first().click();
    await expect(statsPanel.locator('.raw-inspect-box pre')).toContainText('"source": "synthetic"');

    // Switch to Continuous mode, compile, start, and manually stop via sticky StatusStrip Stop
    await page.getByRole('button', { name: /^Continuous$/i }).click();
    await page.locator('.status-strip').getByRole('button', { name: /Compile \(2\)/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
    await page.getByLabel(/Arm this synthetic demo run/i).check();
    await page.locator('.status-strip').getByRole('button', { name: /Start STL/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Start run$/i }).click();
    await expect(page.locator('.status-strip .run-pill')).toContainText('RUNNING');

    // Stop from sticky strip
    await page.locator('.status-strip').getByRole('button', { name: /Stop run/i }).click();
    await expect(page.getByText(/Stopped by operator/i)).toBeVisible();
  });

  test('port protocols expansion, ARP resolve, IGMPv2 Join and per-row Leave', async ({ page }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();

    // Quick Resolve ARP directly from collapsed bar
    await page.getByRole('button', { name: /Resolve ARP/i }).click();
    await expect(page.getByText(/Synthetic ARP resolution completed/i)).toBeVisible();

    // Expand protocols bar, join multicast group, verify active rows, leave individually
    await page.getByRole('button', { name: /Port protocols/i }).click();
    await expect(page.getByLabel('IGMPv2 group')).toBeVisible();
    await page.getByRole('button', { name: /^Join group$/i }).click();
    await expect(page.getByText('IGMPv2: 2 reporting')).toBeVisible();

    // Leave just Port 0 using the direct per-row Leave button
    await page.getByRole('button', { name: 'Leave 239.1.1.1 on Port 0' }).click();
    await expect(page.getByText('IGMPv2: 1 reporting')).toBeVisible();

    // Leave remaining Port 1
    await page.getByRole('button', { name: 'Leave 239.1.1.1 on Port 1' }).click();
    await expect(page.getByText('IGMPv2: idle')).toBeVisible();
  });

  test('mode switching STL to ASTF, unique dst_port check, and ASTF compile', async ({ page }) => {
    // Switch to ASTF mode from sidebar
    await page.locator('.sidebar').getByRole('button', { name: /Stateful/i }).click();
    await expect(page.locator('.crumb-root')).toHaveText('ASTF');
    await expect(page.getByText('Application templates')).toBeVisible();

    // Acquire engine & verify flow diagram
    await page.getByRole('button', { name: /Acquire engine/i }).click();
    await expect(page.locator('.flow-diagram')).toContainText('CLIENT POOL');

    // Duplicate template -> auto-increments dst_port (80 -> 81), then test duplicate detection
    await page.getByRole('button', { name: /Duplicate selected/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(2);
    await page.locator('.inline-editor').getByLabel('Destination port').fill('80');
    await expect(
      page.locator('.inline-editor').getByText(/Duplicate destination port 80/i).first(),
    ).toBeVisible();

    await page.locator('.inline-editor').getByLabel('Destination port').fill('81');
    await page.locator('.inline-editor').getByRole('button', { name: /Compile 2 templates/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
  });

  test('theme persistence and state hydration across page reload', async ({ page }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    await page.locator('.status-strip').getByRole('button', { name: /Compile \(2\)/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');

    // Toggle to light theme
    await page.getByRole('button', { name: /Switch to light theme/i }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // Reload page — theme and compiled backend profile should hydrate cleanly
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('button', { name: /Ports acquired/i })).toBeVisible();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
  });

  test('narrow viewport renders without horizontal page overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: /Open navigation menu/i })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(2);
  });
});
