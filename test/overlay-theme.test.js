import assert from 'node:assert/strict';
import { test } from 'node:test';
import { luminance, parseColor, surfaceColor, themePlan, wantsDark } from '../web/overlay/theme.js';

test('parses the colours a browser reports, and rejects the rest', () => {
  assert.deepEqual(parseColor('rgb(31, 35, 40)'), { r: 31, g: 35, b: 40, a: 1 });
  assert.deepEqual(parseColor('rgba(0, 0, 0, 0)'), { r: 0, g: 0, b: 0, a: 0 });
  assert.deepEqual(parseColor('rgb(0 0 0 / 50%)'), { r: 0, g: 0, b: 0, a: 0.5 });
  assert.equal(parseColor('transparent'), null);
  assert.equal(parseColor(), null);
});

test('luminance runs from black to white', () => {
  assert.equal(luminance({ r: 0, g: 0, b: 0 }), 0);
  assert.ok(Math.abs(luminance({ r: 255, g: 255, b: 255 }) - 1) < 1e-9);
  assert.ok(luminance({ r: 31, g: 35, b: 40 }) < 0.05);
});

test('the surface is the first background that is actually painted', () => {
  assert.deepEqual(surfaceColor(['rgba(0, 0, 0, 0)', 'rgb(18, 18, 18)']), { r: 18, g: 18, b: 18, a: 1 });
  assert.equal(surfaceColor(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']), null);
  assert.equal(surfaceColor(['rgba(0, 0, 0, 0.2)']), null);
});

test('a saved choice beats the system setting', () => {
  assert.equal(wantsDark('light', true), false);
  assert.equal(wantsDark('dark', false), true);
  assert.equal(wantsDark(null, true), true);
  assert.equal(wantsDark(null, false), false);
});

test('a light page is inverted, a dark one is left alone, light mode never touches the page', () => {
  const white = parseColor('rgb(255, 255, 255)');
  const night = parseColor('rgb(18, 18, 18)');
  assert.deepEqual(themePlan({ wantsDark: true, surface: white }), { invert: true });
  assert.deepEqual(themePlan({ wantsDark: true, surface: night }), { invert: false });
  assert.deepEqual(themePlan({ wantsDark: false, surface: white }), { invert: false });
});

test('a page with no background of its own is inverted from a white canvas', () => {
  assert.deepEqual(themePlan({ wantsDark: true, surface: null }), { invert: true });
});
