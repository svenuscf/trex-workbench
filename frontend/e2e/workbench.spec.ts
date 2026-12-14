import { expect, test, type Page } from '@playwright/test';

async function resetDemoSession(page: Page, mode: 'STL' | 'ASTF' = 'STL') {
  const headers = { 'Content-Type': 'application/json', 'X-TRex-Workbench': '1' };
  await page.request.post('/api/stop', { headers, data: {} }).catch(() => {});
  await page.request.post('/api/arp/stop', { headers, data: {} }).catch(() => {});
  await page.request.post('/api/network-policy', {
    headers,
    data: { session_allow_cidrs: [], allow_public: false },
  }).catch(() => {});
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
    await expect(
      page.locator('.source-chip').getByText('SYNTHETIC DEMO', { exact: true }),
    ).toBeVisible();
  });

  test('docked tabbed inspector, independent row edits, dynamic port list, add/duplicate/remove', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    await expect(page.getByRole('button', { name: /Ports acquired/i })).toBeVisible();

    // Uninterrupted Traffic Matrix shows both seeded rows together above the docked inspector
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(2);
    const inspector = page.locator('.docked-inspector');
    await expect(inspector).toBeVisible();

    // Dynamic port list reflects engine ports (P0..P3)
    const txPortSelect = inspector.getByLabel('Transmit port');
    await expect(txPortSelect.locator('option')).toHaveCount(4);
    await expect(txPortSelect.locator('option').first()).toContainText('P0 (UP)');

    // Edit row 1 name on Headers tab, then frame size & rate on Rate & Burst tab
    await inspector.getByLabel('Traffic item name').fill('Upstream UDP 512B');
    await inspector.getByRole('tab', { name: /Framing, Rate & Burst/i }).click();
    await inspector.getByRole('button', { name: '576', exact: true }).click();
    await inspector.getByLabel('Stream rate').fill('2500');

    // Switch to row 2 — verify row 1 kept its independent edits
    const secondRowBtn = page.locator('.stream-name', { hasText: 'UDP / server to client' });
    await secondRowBtn.click();
    await expect(page.locator('.stream-name', { hasText: 'Upstream UDP 512B' })).toBeVisible();
    await inspector.getByRole('tab', { name: /Headers & L2–L4/i }).click();
    await expect(inspector.getByLabel('Traffic item name')).toHaveValue('UDP / server to client');

    // Add a 3rd stream, duplicate it, remove duplicate via per-row trash icon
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

  test('stream presets, ICMP, IPv6, and Single/Multi-Burst compile and finite burst completion', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();

    // Load IMIX preset replacing existing streams -> 3 streams
    await page.getByRole('button', { name: /Add preset/i }).click();
    await page.getByLabel(/Replace existing/i).check();
    await page.getByRole('menuitem', { name: /IMIX Standard/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(3);

    // Append ICMPv4, IPv6 ICMPv6, and Single Burst presets
    await page.getByRole('button', { name: /Add preset/i }).click();
    await page.getByLabel(/Replace existing/i).uncheck();
    await page.getByRole('menuitem', { name: /ICMPv4 Ping/i }).click();
    await page.getByRole('button', { name: /Add preset/i }).click();
    await page.getByRole('menuitem', { name: /IPv6 ICMPv6 Echo/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(5);

    // Compile mixed IPv4 UDP + ICMP + IPv6 ICMPv6 profile
    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 5 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');

    // Replace with Single Burst preset, tweak to 200 pkts @ 1000 pps -> completes quickly
    await page.getByRole('button', { name: /Add preset/i }).click();
    await page.getByLabel(/Replace existing/i).check();
    await page.getByRole('menuitem', { name: /Single Burst Counter Proof/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(1);
    const inspector = page.locator('.docked-inspector');
    await inspector.getByRole('tab', { name: /Framing, Rate & Burst/i }).click();
    await inspector.getByLabel('Total burst packets').fill('200');
    await inspector.getByLabel('Stream rate').fill('1000');

    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 1 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
    await page.locator('.status-strip').getByRole('button', { name: /Start STL/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Start run$/i }).click();
    await expect(page.getByText(/Completed finite burst · synthetic result/i)).toBeVisible({
      timeout: 8_000,
    });
  });

  test('RFC network policy: allows 100.64/10 & 192.168/16, blocks RFC reserved, supports 1-click custom/public override', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    const inspector = page.locator('.docked-inspector');

    // RFC 6598 (100.68.0.10) and RFC 1918 (192.168.10.2) are accepted by default
    await inspector.getByLabel('Source IPv4').fill('100.68.0.10');
    await inspector.getByLabel('Destination IPv4').fill('192.168.10.2');
    await expect(
      page.locator('.traffic-panel').getByRole('button', { name: /Compile 2 streams/i }),
    ).toBeEnabled();

    // Immutable RFC reserved loopback (127.0.0.1) is hard-blocked with no override button
    await inspector.getByLabel('Source IPv4').fill('127.0.0.1');
    await expect(inspector.getByText(/RFC reserved range 127\.0\.0\.0\/8/i).first()).toBeVisible();
    await expect(inspector.getByRole('button', { name: /Allow 127\.0\.0\.1/i })).toHaveCount(0);

    // Public IP is blocked by default, with 1-click session allow button
    await inspector.getByLabel('Source IPv4').fill('100.68.0.10');
    await inspector.getByLabel('Destination IPv4').fill('93.184.216.34');
    await expect(inspector.getByText(/outside allowed RFC lab networks/i).first()).toBeVisible();
    await inspector.getByRole('button', { name: /Allow 93\.184\.216\.34\/32/i }).click();
    await expect(page.locator('.sidebar').getByText('+1', { exact: true })).toBeVisible();
    await expect(
      page.locator('.traffic-panel').getByRole('button', { name: /Compile 2 streams/i }),
    ).toBeEnabled();

    // Open System & access -> verify custom chip & confirmed public override toggle
    await page.locator('.sidebar').getByRole('button', { name: /System & access/i }).click();
    await expect(page.getByText('100.64.0.0/10')).toBeVisible();
    await expect(page.getByText('93.184.216.34/32')).toBeVisible();
    await page.getByRole('button', { name: /Allow any public IP/i }).click();
    await page.getByRole('button', { name: /Confirm allow public IPs/i }).click();
    await expect(page.getByText('Public IP override active')).toBeVisible();
    await page.getByRole('button', { name: /Reset session overrides/i }).click();
    await expect(page.getByText('RFC lab defaults')).toBeVisible();

    // Return to workspace: fix IP, check duplicate PG ID & IPv6 RFC policy, compile 100% line rate
    await page.locator('.sidebar').getByRole('button', { name: /Traffic workspace/i }).click();
    await inspector.getByLabel('Destination IPv4').fill('20.0.0.2');
    await inspector.getByLabel('PG ID').fill('1002');
    await expect(inspector.getByText(/Duplicate PG ID 1002/i).first()).toBeVisible();

    await inspector.getByLabel('PG ID').fill('1001');
    await inspector.getByRole('button', { name: 'IPv6', exact: true }).click();
    await inspector.getByLabel('Source IPv6').fill('2606:4700::1');
    await expect(inspector.getByText(/outside allowed RFC IPv6 lab networks/i).first()).toBeVisible();

    await inspector.getByLabel('Source IPv6').fill('2001:2::10');
    await inspector.getByRole('tab', { name: /Framing, Rate & Burst/i }).click();
    await inspector.getByLabel('Rate unit').selectOption('percent');
    await inspector.getByRole('button', { name: '100%', exact: true }).click();
    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 2 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
  });

  test('timed STL run, Escape cancels modal, live stats & raw JSON inspection, continuous Stop', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();

    await page.getByLabel('Duration (seconds)').fill('1');
    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 2 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');

    // Test Escape cancels confirmation modal
    await page.locator('.run-panel').getByRole('button', { name: /Start STL run/i }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    // Start timed run
    await page.locator('.run-panel').getByRole('button', { name: /Start STL run/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Start run$/i }).click();
    await expect(page.getByText(/Completed duration · synthetic result/i)).toBeVisible({
      timeout: 10_000,
    });

    // Stream / PG statistics: Drop rate, Drops/Loss, Seq pill, Min/Max latency, and inline raw JSON
    const statsPanel = page.locator('.stats-panel');
    await statsPanel.getByRole('tab', { name: /Stream \/ PG/i }).click();
    await expect(statsPanel.locator('tbody tr')).toHaveCount(2);
    await expect(statsPanel.getByRole('button', { name: 'Tx / Rx L1', exact: true })).toBeVisible();
    await expect(statsPanel.getByText(/Mbps|Kbps|Gbps/).first()).toBeVisible();
    await expect(statsPanel.getByText(/loss/i).first()).toBeVisible();
    await expect(statsPanel.locator('.seq-pill').first()).toBeVisible();
    await expect(statsPanel.getByText(/\d+–\d+ µs/).first()).toBeVisible();
    await expect(statsPanel.getByText(/p99 \d+/).first()).toBeVisible();
    await statsPanel.getByRole('button', { name: /^Inspect$/i }).first().click();
    await expect(statsPanel.locator('.hist-inline-card svg')).toBeVisible();
    await expect(statsPanel.locator('.raw-inspect-box pre')).toContainText('"source": "synthetic"');

    // Dedicated Per-PG Latency Histogram panel: percentiles, Log/Linear scale, CDF toggle, PG switch, bar hover
    const histPanel = page.locator('.hist-panel');
    await expect(histPanel).toBeVisible();
    await expect(histPanel.locator('.hist-kpi')).toHaveCount(10);
    await expect(histPanel.locator('.hist-bar-group').first()).toBeVisible();
    await histPanel.getByRole('button', { name: 'Log', exact: true }).click();
    await expect(histPanel.getByRole('button', { name: 'Log', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await histPanel.getByRole('button', { name: 'Linear', exact: true }).click();
    const cdfBtn = histPanel.getByRole('button', { name: 'CDF', exact: true });
    await cdfBtn.click();
    await expect(cdfBtn).toHaveAttribute('aria-pressed', 'false');
    await cdfBtn.click();
    await expect(cdfBtn).toHaveAttribute('aria-pressed', 'true');
    await histPanel.locator('.hist-bar-group').first().focus();
    await expect(histPanel.locator('.hist-readout')).toContainText(/Count/i);
    await histPanel.getByRole('tab').nth(1).click();
    await expect(histPanel.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');

    // Dedicated Per-Stream Flow Telemetry chart: Stacked/Lines, metric switch, series toggle
    const sfPanel = page.locator('.stream-chart-panel');
    await expect(sfPanel).toBeVisible();
    await expect(sfPanel.locator('.stream-legend-pill')).toHaveCount(2);
    await sfPanel.getByRole('button', { name: 'Stacked', exact: true }).click();
    await expect(sfPanel.getByRole('button', { name: 'Stacked', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await sfPanel.getByRole('button', { name: 'Latency (us)', exact: true }).click();
    await expect(sfPanel.getByRole('button', { name: 'Stacked', exact: true })).toBeDisabled();
    await sfPanel.getByRole('button', { name: 'L1 Throughput', exact: true }).click();
    await sfPanel.locator('.stream-legend-pill').first().click();
    await expect(sfPanel.locator('.stream-legend-pill').first()).toHaveAttribute('aria-pressed', 'false');
    await sfPanel.getByRole('button', { name: /Show all/i }).click();

    // Toggle latency OFF on row 2 via 1-click LAT button and verify 'Off' tag renders after compile
    await page.locator('tbody tr.traffic-row').nth(1).locator('.lat-toggle').click();
    await expect(page.locator('tbody tr.traffic-row').nth(1).locator('.lat-toggle')).toHaveText('LAT OFF');
    await page.locator('.status-strip').getByRole('button', { name: /Compile \(2\)/i }).click();
    await expect(statsPanel.locator('.lat-off-tag')).toHaveText('Off');

    // Continuous mode works immediately WITHOUT needing to recompile -> sticky StatusStrip Stop
    await page.getByRole('button', { name: /^Continuous$/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
    await page.locator('.status-strip').getByRole('button', { name: /Start STL/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Start run$/i }).click();
    await expect(page.locator('.status-strip .run-pill')).toContainText('RUNNING');

    await page.locator('.status-strip').getByRole('button', { name: /Stop run/i }).click();
    await expect(page.getByText(/Stopped by operator/i)).toBeVisible();

    // Throughput chart view modes (Overlay / Mirror / Split) and Tx/Rx legend toggle
    const chartPanel = page.locator('.chart-panel');
    await chartPanel.getByRole('button', { name: 'Mirror', exact: true }).click();
    await expect(chartPanel.getByRole('button', { name: 'Mirror', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await chartPanel.getByRole('button', { name: 'Split', exact: true }).click();
    await expect(chartPanel.getByRole('button', { name: 'Split', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await chartPanel.getByRole('button', { name: 'Overlay', exact: true }).click();
    const txToggle = chartPanel.locator('.legend-btn.tx');
    await txToggle.click();
    await expect(txToggle).toHaveAttribute('aria-pressed', 'false');
    await txToggle.click();
    await expect(txToggle).toHaveAttribute('aria-pressed', 'true');
  });

  test('port protocols: Resolve ARP, periodic ARP/GARP keepalive, IGMPv2 Join and per-row Leave', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    await page.locator('.sidebar').getByRole('button', { name: /Control plane/i }).click();

    // Quick Resolve ARP directly from collapsed bar
    await page.getByRole('button', { name: /Resolve ARP/i }).click();
    await expect(page.getByText(/Synthetic ARP resolution completed/i)).toBeVisible();

    // Expand protocols bar -> Start continuous periodic ARP keepalive & stop per-port
    await page.getByRole('button', { name: /Port protocols/i }).click();
    await page.getByRole('button', { name: /Start periodic ARP/i }).click();
    await expect(page.getByText(/ARP\/GARP: 2 periodic/i)).toBeVisible();
    await expect(page.locator('.protocols-panel').getByText('Until Stop').first()).toBeVisible();
    await page.getByRole('button', { name: 'Stop periodic ARP on Port 0' }).click();
    await expect(page.getByText(/ARP\/GARP: 1 periodic/i)).toBeVisible();
    await page.getByRole('button', { name: /^Stop all$/i }).click();
    await expect(page.getByText(/ARP\/GARP: auto pre-run/i)).toBeVisible();

    // Join multicast group & leave per-row
    await page.getByRole('button', { name: /^Join group$/i }).click();
    await expect(page.getByText('IGMPv2: 2 reporting')).toBeVisible();
    await page.getByRole('button', { name: 'Leave 239.1.1.1 on Port 0' }).click();
    await expect(page.getByText('IGMPv2: 1 reporting')).toBeVisible();
    await page.getByRole('button', { name: 'Leave 239.1.1.1 on Port 1' }).click();
    await expect(page.getByText('IGMPv2: idle')).toBeVisible();
  });

  test('mode switching STL to ASTF, unique dst_port check, and ASTF compile', async ({ page }) => {
    await page.locator('.sidebar').getByRole('button', { name: /Stateful/i }).click();
    await expect(page.locator('.crumb-root')).toHaveText('ASTF');
    await expect(page.getByText('Application templates')).toBeVisible();

    await page.getByRole('button', { name: /Acquire engine/i }).click();
    await expect(page.locator('.flow-diagram')).toContainText('CLIENT POOL');

    // Duplicate template via row action -> auto-increments dst_port (80 -> 81), then provoke duplicate
    await page.getByRole('button', { name: /Duplicate TCP application 1/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(2);
    const inspector = page.locator('.docked-inspector');
    await inspector.getByLabel('Destination TCP port').fill('80');
    await expect(inspector.getByText(/Duplicate destination port 80/i).first()).toBeVisible();

    await inspector.getByLabel('Destination TCP port').fill('81');
    // Dial 1 Gbps target L7 throughput via Workload & Payload quick-dial (auto-scales CPS & payload up to 1 MiB)
    await inspector.getByRole('tab', { name: /Workload & Payload/i }).click();
    await inspector.getByRole('button', { name: '1G', exact: true }).click();
    await expect(page.locator('.traffic-panel')).toContainText(/1\.00 Gbps L7/i);
    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 2 templates/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
    await expect(page.locator('.status-strip').getByText('Sessions / sec')).toBeVisible();
    await expect(page.locator('.status-strip').getByText('Holding sessions')).toBeVisible();
    const statsPanel = page.locator('.stats-panel');
    await statsPanel.getByRole('tab', { name: /Templates/i }).click();
    await expect(statsPanel.getByRole('button', { name: 'Tx / Rx L7', exact: true })).toBeVisible();
    await expect(statsPanel.getByRole('button', { name: 'Sessions / s', exact: true })).toBeVisible();
    await expect(statsPanel.getByRole('button', { name: 'Holding', exact: true })).toBeVisible();
  });

  test('engine mode mismatch preserves STL workspace and offers 1-click Demo preview recovery', async ({
    page,
  }) => {
    // Add a 3rd STL stream so we can verify it is NOT wiped on a failed ASTF mode switch
    await page.getByRole('button', { name: /Add stream/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(3);

    // Intercept the first ASTF connect to simulate a live STL-only TRex engine mismatch
    let intercepted = false;
    await page.route('**/api/connect', async (route) => {
      const body = route.request().postDataJSON() as { mode?: string };
      if (!intercepted && body?.mode === 'ASTF') {
        intercepted = true;
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            detail:
              'Engine mode mismatch: live TRex server is running in STL mode, not ASTF. Restart TRex on the host with -i --astf for live ASTF, or switch to Demo engine to preview ASTF.',
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.locator('.sidebar').getByRole('button', { name: /Stateful/i }).click();
    await expect(page.getByText('Engine mode mismatch').first()).toBeVisible();
    // Workspace stayed in STL with all 3 streams preserved
    await expect(page.locator('.crumb-root')).toHaveText('STL');
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(3);

    // Clicking "Preview ASTF in Demo" cleanly switches to Demo ASTF
    await page.getByRole('button', { name: /Preview ASTF in Demo/i }).click();
    await expect(page.locator('.crumb-root')).toHaveText('ASTF');
    await expect(page.getByText('Application templates')).toBeVisible();
  });

  test('opt-in engine mode switcher opens confirmation modal and invokes /api/engine/mode', async ({
    page,
  }) => {
    let switchPayload: unknown = null;
    await page.route('**/api/state', async (route) => {
      const resp = await route.fetch();
      const data = await resp.json();
      data.engine_control = true;
      data.driver = 'live';
      data.live_enabled = true;
      await route.fulfill({ response: resp, json: data });
    });
    await page.route('**/api/connect', async (route) => {
      const body = route.request().postDataJSON() as { mode?: string };
      if (body?.mode === 'ASTF') {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            detail: 'Engine mode mismatch: live TRex server is running in STL mode, not ASTF.',
          }),
        });
        return;
      }
      await route.continue();
    });
    await page.route('**/api/engine/mode', async (route) => {
      switchPayload = route.request().postDataJSON();
      const res = await page.request.post('/api/connect', {
        headers: { 'Content-Type': 'application/json', 'X-TRex-Workbench': '1' },
        data: { driver: 'demo', mode: 'ASTF' },
      });
      const data = await res.json();
      data.driver = 'live';
      data.live_enabled = true;
      data.engine_control = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    });

    await page.goto('/');
    await expect(page.locator('.source-chip').getByText('LIVE ENGINE')).toBeVisible();

    await page.locator('.sidebar').getByRole('button', { name: /Stateful/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Switch live TRex engine to ASTF?');

    // Escape cancels cleanly without switching
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('.crumb-root')).toHaveText('STL');

    // Click "Switch engine to ASTF" from the mismatch banner and confirm
    await page.locator('.alert-banner').getByRole('button', { name: /Switch engine to ASTF/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Switch engine to ASTF/i }).click();
    await expect(page.locator('.crumb-root')).toHaveText('ASTF');
    expect(switchPayload).toEqual({ mode: 'ASTF', confirmation: 'SWITCH' });
  });

  test('theme persistence and state hydration across page reload', async ({ page }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    await page.locator('.status-strip').getByRole('button', { name: /Compile \(2\)/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');

    await page.getByRole('button', { name: /Switch to light theme/i }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('button', { name: /Ports acquired/i })).toBeVisible();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
  });

  test('QoS & Encap headers (DSCP/ECN, QinQ, VXLAN, TTL, MAC) and Endpoint Groups generator', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();

    // Configure QoS, ECN, TTL, QinQ, MAC override, and VXLAN on stream 1 via the QoS & Encap tab
    const inspector = page.locator('.docked-inspector');
    await inspector.getByRole('tab', { name: /QoS & Encap/i }).click();
    await inspector.getByRole('button', { name: 'EF', exact: true }).click();
    await inspector.getByLabel('ECN', { exact: true }).selectOption('2');
    await inspector.getByLabel('TTL / Hop-Limit').fill('32');
    await inspector.getByLabel('802.1ad Outer S-Tag').fill('100');
    await inspector.getByLabel('Source MAC override').fill('02:aa:bb:cc:dd:01');
    await inspector.getByLabel('Enable VXLAN encapsulation').check();
    await inspector.getByLabel('VXLAN VNI').fill('10100');

    // Verify wire header stack reflects all configured layers and compiles cleanly
    const stack = inspector.locator('.packet-stack');
    await expect(stack).toContainText('802.1ad · S100');
    await expect(stack).toContainText('802.1Q · C200');
    await expect(stack).toContainText('VXLAN · 10100');
    await expect(stack).toContainText('EF(46)/ECT(0)');
    await expect(stack).toContainText('TTL 32');
    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 2 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');

    // Open Control plane tab -> Expand Endpoint Groups, add optional VTEPs, verify default stays Native L2/L3, then opt into VXLAN
    await page.locator('.sidebar').getByRole('button', { name: /Control plane/i }).click();
    const epPanel = page.locator('.ep-panel');
    await epPanel.getByRole('button', { name: /ENDPOINT GROUPS/i }).click();
    await epPanel.getByRole('button', { name: /^Edit$/i }).first().click();
    await epPanel.getByLabel('Optional VTEP IPv4 (VXLAN only)').fill('10.0.0.2');
    await epPanel.getByLabel('Optional VXLAN VNI').fill('20200');
    await epPanel.getByRole('button', { name: /^Done$/i }).click();
    await epPanel.getByRole('button', { name: /^Edit$/i }).nth(1).click();
    await epPanel.getByLabel('Optional VTEP IPv4 (VXLAN only)').fill('20.0.0.2');
    await epPanel.getByRole('button', { name: /^Done$/i }).click();

    // Default encapsulation is Native L2/L3 (must NOT force VXLAN); generating jumps to Traffic workspace
    await expect(epPanel.locator('.ep-gen-preview')).toContainText('Will generate 2 native L2/L3 STL streams');
    await epPanel.getByRole('button', { name: /Generate 2 streams/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(2);
    await expect(page.locator('.traffic-table')).not.toContainText('VXLAN 20200');

    // Return to Control plane and explicitly switch Encapsulation to VXLAN overlay + RoCEv2 QoS
    await page.locator('.sidebar').getByRole('button', { name: /Control plane/i }).click();
    await epPanel.getByRole('button', { name: /ENDPOINT GROUPS/i }).click();
    await epPanel.getByLabel('Generator encapsulation').selectOption('vxlan');
    await expect(epPanel.locator('.ep-gen-preview')).toContainText('Will generate 2 VXLAN overlay STL streams');
    await epPanel.getByLabel('Generator QoS marking').selectOption('roce');
    await epPanel.getByRole('button', { name: /Generate 2 streams/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(2);
    await expect(page.locator('.traffic-table')).toContainText('VXLAN 20200');
    await expect(page.locator('.traffic-table')).toContainText('AF31(26)/ECT(0)');
    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 2 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');
  });

  test('BGP Routing panel: preview bird.conf, apply peers & inject routes, send traffic, withdraw', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();
    await page.locator('.sidebar').getByRole('button', { name: /Control plane/i }).click();

    const bgpPanel = page.locator('.bgp-panel');
    await bgpPanel.getByRole('button', { name: /BGP ROUTING/i }).click();
    await bgpPanel.getByRole('button', { name: /Dual-port \(P0 \+ P1\)/i }).click();
    await bgpPanel.getByRole('button', { name: /Add peer/i }).click();
    await bgpPanel.getByRole('button', { name: /Preview bird\.conf/i }).click();
    await expect(bgpPanel.locator('.bgp-preview-box pre')).toContainText('protocol bgp bgp_p0');
    await expect(bgpPanel.locator('.bgp-preview-box pre')).toContainText('protocol bgp bgp_p1');
    await expect(bgpPanel.locator('.bgp-preview-box pre')).toContainText('router id 20.0.0.3;');
    await expect(bgpPanel.locator('.bgp-preview-box pre')).toContainText('route 10.200.0.0/24 via 10.0.0.2');

    await bgpPanel.getByRole('button', { name: /Apply BGP & inject/i }).click();
    await expect(bgpPanel).toContainText('BGP ACTIVE');
    await expect(bgpPanel).toContainText('3/3 Established');
    // Sidebar badge reflects active BGP while away from Control plane
    await expect(page.locator('.sidebar').getByText('BGP', { exact: true })).toBeVisible();

    // Bridge injected route pool straight into Traffic Matrix (auto-navigates to workspace) and compile
    await bgpPanel.getByRole('button', { name: /Send traffic/i }).first().click();
    await expect(page.locator('.traffic-table')).toContainText('10.200.0.10');
    await page.locator('.traffic-panel').getByRole('button', { name: /Compile 3 streams/i }).click();
    await expect(page.locator('.run-pill').first()).toHaveText('COMPILED');

    await page.locator('.sidebar').getByRole('button', { name: /Control plane/i }).click();
    await bgpPanel.getByRole('button', { name: /Withdraw BGP/i }).click();
    await expect(bgpPanel).not.toContainText('BGP ACTIVE');
  });

  test('LB Stress Wizard & Multi-Field STLVM (Goal Cards, Advanced VIP/port sweep, Generate & Compile)', async ({
    page,
  }) => {
    await page.getByRole('button', { name: /Acquire \(2\)/i }).click();

    await page.getByRole('button', { name: /LB Stress Wizard/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('LB Stress Wizard');

    // Pick 400G DSR goal card -> shows cap banner -> click 10G preset -> pick IMIX
    await dialog.getByRole('radio', { name: /400G Cilium/i }).click();
    await expect(dialog).toContainText(/exceeds this host/i);
    await dialog.getByRole('button', { name: '10G', exact: true }).click();
    await dialog.getByLabel('Wizard frame profile').selectOption('imix');

    // Advanced section starts collapsed; expand to confirm 100 VIPs + STATS OFF
    await dialog.getByRole('button', { name: /Advanced flow, VIP & VM settings/i }).click();
    await expect(dialog.getByLabel('Wizard VIP count')).toHaveValue('100');
    await expect(dialog.getByLabel(/Disable PG flow-stats on bulk streams/i)).toBeChecked();

    // 1-click Generate & Compile creates all 4 streams AND compiles immediately
    await dialog.getByRole('button', { name: /Generate & Compile/i }).click();
    await expect(page.locator('tbody tr.traffic-row')).toHaveCount(4);
    await expect(page.locator('.traffic-table')).toContainText('STATS OFF');
    await expect(page.locator('.traffic-table')).toContainText('×100 VIP');
    await expect(page.locator('.traffic-table')).toContainText('×16384 sport');
    await expect(page.locator('.traffic-table')).toContainText('RAND');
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
