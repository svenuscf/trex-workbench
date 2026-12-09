import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const venvPython = path.join(repoRoot, '.venv', 'bin', 'python');
const pythonBin =
  process.env.TREX_GUI_PYTHON || (fs.existsSync(venvPython) ? venvPython : 'python3');
const reportsDir = path.join(os.tmpdir(), 'trex-workbench-e2e-reports');
const port = Number(process.env.TREX_E2E_PORT || 18765);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    ...(process.env.TREX_E2E_CHANNEL
      ? { browserName: 'chromium' as const, channel: process.env.TREX_E2E_CHANNEL }
      : {}),
    viewport: { width: 1440, height: 920 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `"${pythonBin}" -m uvicorn backend.app:app --host 127.0.0.1 --port ${port}`,
    cwd: repoRoot,
    url: `http://127.0.0.1:${port}/api/state`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      ...process.env,
      TREX_GUI_ALLOW_LIVE_TRAFFIC: '0',
      TREX_SDK: path.join(os.tmpdir(), 'trex-no-sdk'),
      TREX_GUI_REPORTS: reportsDir,
    },
  },
});
