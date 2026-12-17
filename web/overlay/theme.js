const COLOR = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+)(%)?)?\s*\)/;
const DARK_LUMINANCE = 0.18;
const OPAQUE = 0.5;

export function parseColor(text = '') {
  const match = COLOR.exec(text);
  if (!match) {
    return null;
  }
  const [, r, g, b, alpha, isPercent] = match;
  const opacity = alpha === undefined ? 1 : Number(alpha) / (isPercent ? 100 : 1);
  return { r: Number(r), g: Number(g), b: Number(b), a: opacity };
}

export function luminance({ r, g, b }) {
  const [red, green, blue] = [r, g, b].map((channel) => {
    const value = channel / 255;
    return value <= 0.04 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function surfaceColor(backgrounds) {
  return backgrounds.map((text) => parseColor(text)).find((color) => color && color.a >= OPAQUE) ?? null;
}

export const wantsDark = (choice, prefersDark) => (choice ? choice === 'dark' : prefersDark);

export function themePlan({ wantsDark: isDark, surface }) {
  const isPageDark = surface !== null && luminance(surface) < DARK_LUMINANCE;
  return { invert: isDark && !isPageDark };
}
