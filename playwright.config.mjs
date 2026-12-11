import { defineConfig, devices } from '@playwright/test';
const browserPort = Number(process.env.BROWSER_TEST_PORT || 4327);
if (!Number.isInteger(browserPort) || browserPort < 1 || browserPort > 65535) throw new Error('Invalid BROWSER_TEST_PORT');
const browserBase = `http://127.0.0.1:${browserPort}`;

export default defineConfig({
  testDir: './tests',
  testMatch: ['browser.spec.mjs','console.browser.spec.mjs','console-compare.browser.spec.mjs','console-video.browser.spec.mjs'],
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: browserBase, trace: 'retain-on-failure', ...((process.platform === 'darwin' || process.env.BROWSER_TEST_CHANNEL === 'chrome') ? { channel: 'chrome' } : {}) },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } }
  ],
  webServer: {
    command: 'node scripts/browser-server.mjs',
    url: `${browserBase}/health`,
    reuseExistingServer: false,
    timeout: 15000
  }
});
