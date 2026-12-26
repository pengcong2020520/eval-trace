import { defineConfig, devices } from '@playwright/test';
// Use the managed test runtime unless the caller selects a channel.
const browserChannel = process.env.BROWSER_TEST_CHANNEL?.trim();
const browserPort = Number(process.env.BROWSER_TEST_PORT || 4327);
if (!Number.isInteger(browserPort) || browserPort < 1 || browserPort > 65535) throw new Error('Invalid BROWSER_TEST_PORT');
const browserBase = `http://127.0.0.1:${browserPort}`;

export default defineConfig({
  testDir: './tests',
  testMatch: ['*.browser.spec.mjs'],
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: browserBase,
    trace: 'retain-on-failure',
    ...(browserChannel ? { channel: browserChannel } : {}),
  },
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
