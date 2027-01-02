// make e2e-demo: the demo website as it is deployed, clicked through in a browser. It needs neither fusen nor an agent.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'demo',
  outputDir: '../dist/e2e-results',
  fullyParallel: true,
  expect: { timeout: 20_000 },
  reporter: 'list',
  use: { channel: 'chrome', screenshot: 'only-on-failure', video: 'retain-on-failure' },
});
