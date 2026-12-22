// For tests of sharing: more people on a page, each in a browser of their own that shares nothing with the owner's.
import { expect } from '@playwright/test';
import { test as web } from './web-fixtures.js';

export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

// `join()` gives the page of one more person. What their page reports as broken fails the test too.
export async function join({ browser }, use) {
  const contexts = [];
  const errors = [];
  await use(async (options) => {
    const context = await browser.newContext(options);
    contexts.push(context);
    const page = await context.newPage();
    page.on('pageerror', (error) => {
      errors.push(error.message);
    });
    return page;
  });
  await Promise.all(contexts.map((context) => context.close()));
  expect(errors, 'errors on the pages of the others').toEqual([]);
}

export const test = web.extend({ join });

export { expect } from '@playwright/test';
