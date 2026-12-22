// What every test starts with, with or without an agent.
import { expect, test } from '@playwright/test';
import { createSandbox } from './sandbox.js';

export const base = test.extend({
  // The dependency on the page makes the browser close first, so a page never sees its server go away in teardown.
  sandbox: async ({ page: _page }, use) => {
    const sandbox = await createSandbox();
    await use(sandbox);
    await sandbox.remove();
  },

  // What the page itself reports as broken fails the test, whatever the test was looking at.
  pageErrors: [
    async ({ page }, use) => {
      const errors = [];
      page.on('pageerror', (error) => {
        errors.push(error.message);
      });
      await use(errors);
      expect(errors, 'errors on the page').toEqual([]);
    },
    { auto: true },
  ],
});
