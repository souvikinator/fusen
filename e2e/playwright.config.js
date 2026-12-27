// make e2e-agents: real agents against a fake model, with real clicks in a real browser. README.md has the details.
import { defineConfig } from '@playwright/test';
import { AGENTS } from './agents/index.js';

const projects = [
  { name: 'web', testDir: 'web' },
  ...Object.keys(AGENTS).map((name) => ({ name, testDir: 'cases', use: { agentName: name } })),
];

const tables = [
  {
    title: 'Agents',
    columns: Object.entries(AGENTS).map(([id, agent]) => ({ id, label: agent.column ?? agent.label })),
  },
  { title: 'The page, without an agent', columns: [{ id: 'web', label: 'Chrome' }] },
];

export default defineConfig({
  globalSetup: './guard.js',
  outputDir: '../dist/e2e-results',
  // Every test has its own folder, ports and agent, so they can run side by side. Each takes up to 1 GB of memory, and
  // on a busy computer good tests fail.
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 2),
  timeout: 90_000,
  expect: { timeout: 20_000 },
  // dist/e2e-status.html is the grid of last results; dist/e2e-report is Playwright's own report of one run.
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: '../dist/e2e-report' }],
    ['./report/status.js', { tables }],
  ],
  use: {
    channel: 'chrome',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    // fusen listens on 127.0.0.1, but Chrome tries ::1 too, where another program may have the same port.
    launchOptions: { args: ['--host-resolver-rules=MAP fusen.localhost 127.0.0.1'] },
  },
  projects,
});
