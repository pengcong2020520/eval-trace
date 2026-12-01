import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: 'browser.spec.mjs',
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://127.0.0.1:4327', trace: 'retain-on-failure', ...(process.platform === 'darwin' ? { channel: 'chrome' } : {}) },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } }
  ],
  webServer: {
    command: 'node scripts/browser-server.mjs',
    url: 'http://127.0.0.1:4327/health',
    reuseExistingServer: false,
    timeout: 15000
  }
});
