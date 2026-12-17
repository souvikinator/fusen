import palette from './colors.js';

export const LIGHT = palette.light;
export const DARK = palette.dark;

export const declarations = (colors) =>
  Object.entries(colors)
    .map(([name, value]) => `--${name}: ${value};`)
    .join(' ');
