// For tests of the page itself: no agent program and no model, so they need nothing but Chrome.
import fs from 'node:fs';
import path from 'node:path';
import { base } from './base.js';
import { reviewPage } from './review-page.js';
import { standInAgent } from './stand-in.js';

const SESSION = 'web';

export const test = base.extend({
  // A running fusen. `write` puts a file next to the pages; `open` opens one with fusen, in this test's tab.
  site: async ({ sandbox, page }, use) => {
    await sandbox.serve();
    const write = (file, text) => fs.writeFileSync(path.join(sandbox.project, file), text);
    const open = async (file, { title = 'Test page' } = {}) => {
      const { stdout } = await sandbox.fusen(['open', file, '--session', SESSION, '--title', title]);
      const [link, pageId] = stdout.match(/http:\S+\/p\/(p_[0-9a-f]+)\//);
      const review = reviewPage({ page, sandbox, pageId });
      await review.open();
      return { ...review, link };
    };
    await use({ write, open });
  },

  agent: async ({ sandbox }, use) => {
    await use(standInAgent(sandbox, SESSION));
  },
});

export { expect } from '@playwright/test';
