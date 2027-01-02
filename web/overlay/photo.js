import { asShownWithin, clamp, hasArea, scrollerOf } from './boxes.js';
import limits from './limits.js';

// The room a photo keeps around its thing, and the smallest photo: the big view shows that much.
const ROOM = 96;
const LEAST = { width: 520, height: 312 };
// A photo is drawn at up to this many pixels across, and no sharper than a dense screen.
const WIDEST = 960;
const SHARPEST = 2;
const QUALITY = 0.8;
// What the browser shows behind a page that sets no colour of its own.
const PAPER = '#ffffff';

const share = (length, whole) => Number((length / whole).toFixed(4));
const moved = ({ x, y, width, height }, by) => ({ x: x + by.x, y: y + by.y, width, height });

export function sizesOf(doc) {
  const root = scrollerOf(doc);
  return {
    screen: { width: root.clientWidth, height: root.clientHeight },
    page: { width: root.scrollWidth, height: root.scrollHeight },
  };
}

// One stretch of the photo: the thing with room around it, at most one screen long, inside the page. A thing too long
// for that is shown around the point its pin is at.
function stretch({ low, length, pin }, screen, page, least) {
  const whole = length + 2 * ROOM;
  const size = Math.min(clamp(whole, Math.min(least, screen), screen), page);
  const middle = whole > size ? pin : low + length / 2;
  return { start: clamp(middle - size / 2, 0, page - size), size };
}

// The area a photo shows: the thing and its pin are given in the same coordinates as the page.
export function areaAround(thing, pin, { screen, page }) {
  const across = stretch({ low: thing.x, length: thing.width, pin: pin.x }, screen.width, page.width, LEAST.width);
  const down = stretch({ low: thing.y, length: thing.height, pin: pin.y }, screen.height, page.height, LEAST.height);
  return { x: across.start, y: down.start, width: across.size, height: down.size };
}

// The area with a screen more on each side, inside the page.
export function widened(area, { screen, page }) {
  const x = Math.max(0, area.x - screen.width);
  const y = Math.max(0, area.y - screen.height);
  return {
    x,
    y,
    width: Math.min(page.width, area.x + area.width + screen.width) - x,
    height: Math.min(page.height, area.y + area.height + screen.height) - y,
  };
}

// Where a box is in the photo, in shares of the photo: the part of it the photo shows.
function markIn(area, box) {
  const left = clamp(box.x, area.x, area.x + area.width);
  const top = clamp(box.y, area.y, area.y + area.height);
  const right = clamp(box.x + box.width, area.x, area.x + area.width);
  const bottom = clamp(box.y + box.height, area.y, area.y + area.height);
  return {
    x: share(left - area.x, area.width),
    y: share(top - area.y, area.height),
    width: share(right - left, area.width),
    height: share(bottom - top, area.height),
  };
}

export function marksIn(area, { thing, lines }) {
  const shown = lines
    ?.map((line) => markIn(area, line))
    .filter((line) => hasArea(line))
    .slice(0, limits.photoLines);
  return { mark: markIn(area, thing), ...(shown && { lines: shown }) };
}

const isOnLine = (rect, line) => rect.top < line.bottom && rect.bottom > line.top;

const joined = (a, b) => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});

// Selected words take one box on each line they run over.
export function linesOf(rects) {
  const lines = [];
  for (const rect of rects) {
    if (!hasArea(rect)) {
      continue;
    }
    const at = lines.findIndex((line) => isOnLine(rect, line));
    if (at === -1) {
      lines.push(rect);
    } else {
      lines[at] = joined(lines[at], rect);
    }
  }
  return lines.map(({ left, top, right, bottom }) => ({ x: left, y: top, width: right - left, height: bottom - top }));
}

// The box of everything painted in a drawing of the copy, which starts at origin in it, cut to the copy.
export function patchOf({ data, width, height }, origin, copy) {
  const low = { x: width, y: height };
  const high = { x: 0, y: 0 };
  for (let at = 3; at < data.length; at += 4) {
    if (data[at] < 128) {
      continue;
    }
    const pixel = (at - 3) / 4;
    const [x, y] = [pixel % width, Math.floor(pixel / width)];
    low.x = Math.min(low.x, x);
    low.y = Math.min(low.y, y);
    high.x = Math.max(high.x, x + 1);
    high.y = Math.max(high.y, y + 1);
  }
  const x = clamp(low.x - origin.x, 0, copy.width);
  const y = clamp(low.y - origin.y, 0, copy.height);
  const right = clamp(high.x - origin.x, 0, copy.width);
  const bottom = clamp(high.y - origin.y, 0, copy.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

// Where the thing is in the copy. An element painted alone is the patch. Words, a gap and a thing in a framed page lie
// in what was painted: the copy may lay that out some pixels away from the page, which its top-left corner tells,
// unless that corner lies beyond the copy.
export function boxesInCopy(patch, { corner, boxes, isThing }) {
  if (isThing) {
    return { thing: patch };
  }
  const shift = { x: patch.x > 0 ? patch.x - corner.x : 0, y: patch.y > 0 ? patch.y - corner.y : 0 };
  const lines = boxes.lines?.map((line) => moved(line, shift));
  return { thing: moved(boxes.thing, shift), ...(lines && { lines }) };
}

// Marks an element's copy with how many steps above the thing it is.
const ABOVE = 'data-fusen-above';

const LABELS = ['data-fusen-invert', 'data-fusen-changed', 'data-fusen-flash', 'data-fusen-updated'];

// The copy carries the page's styles along, so a part that keeps its label would be marked again in the photo.
function dropLabels(clone) {
  for (const label of LABELS) {
    clone.removeAttribute(label);
    for (const node of clone.querySelectorAll(`[${CSS.escape(label)}]`)) {
      node.removeAttribute(label);
    }
  }
}

const show = (marks) => {
  marks.disabled = false;
};

// An element and all that hold it, from the inside out.
function withHolders(element) {
  const line = [];
  for (let at = element; at; at = at.parentElement) {
    line.push(at);
  }
  return line;
}

// Marks the copies of some elements, so that it can be told where they stand, and keeps fusen's own marks out of the
// copy. They are off only while the copy is made, so nobody sees them go.
const copyOf = (elements, marks) => ({
  name: 'fusen-thing',
  beforeClone() {
    marks.disabled = true;
  },
  afterClone({ clone, nodeMap }) {
    show(marks);
    dropLabels(clone);
    const copies = [...nodeMap].filter(([node, source]) => elements.includes(source) && clone.contains(node));
    for (const [copy, source] of copies) {
      copy.setAttribute(ABOVE, String(elements.indexOf(source)));
    }
  },
});

async function capturedWith(snapdom, root, { clip, elements, marks }) {
  try {
    return await snapdom(root, { clip, dpr: 1, plugins: [copyOf(elements, marks)] });
  } finally {
    // A copy that failed never reaches the plugin's second step.
    show(marks);
  }
}

const SOLID = {
  visibility: 'visible',
  background: '#000',
  color: 'transparent',
  '-webkit-text-fill-color': 'transparent',
  'text-shadow': 'none',
  'border-color': '#000',
  'border-image': 'none',
  fill: '#000',
  appearance: 'none',
  outline: 'none',
  'box-shadow': 'none',
  filter: 'none',
  'backdrop-filter': 'none',
  'clip-path': 'none',
  opacity: '1',
};

const HIDE_ALL = 'foreignObject *, foreignObject *::before, foreignObject *::after { visibility: hidden !important; }';

// A drawing with nothing left in it but one marked copy, as one solid patch.
function onlyOneIn(drawing, above) {
  const picture = new DOMParser().parseFromString(drawing, 'image/svg+xml');
  const copy = picture.querySelector(`[${CSS.escape(ABOVE)}="${CSS.escape(above)}"]`);
  if (!copy) {
    return null;
  }
  for (const [property, value] of Object.entries(SOLID)) {
    copy.style.setProperty(property, value, 'important');
  }
  const style = picture.createElementNS('http://www.w3.org/1999/xhtml', 'style');
  style.textContent = HIDE_ALL;
  picture.querySelector('foreignObject').append(style);
  return new XMLSerializer().serializeToString(picture);
}

const sizeOf = ({ vbW, vbH }) => ({ width: Math.ceil(vbW), height: Math.ceil(vbH) });
const asPicture = (drawing) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawing)}`;

// A part of a drawing, painted by the browser itself at a scale. The library that makes the drawing can paint it too,
// but leaves a frame of its own in the page for seconds, and nothing may be in the page that is not the page's.
async function painted(url, { whole, part, scale, paper }) {
  const picture = new Image();
  picture.src = url;
  await picture.decode();
  const canvas = new OffscreenCanvas(Math.round(part.width * scale), Math.round(part.height * scale));
  const brush = canvas.getContext('2d', { willReadFrequently: true });
  if (paper) {
    brush.fillStyle = paper;
    brush.fillRect(0, 0, canvas.width, canvas.height);
  }
  brush.setTransform(scale, 0, 0, scale, -part.x * scale, -part.y * scale);
  brush.drawImage(picture, 0, 0, whole.width, whole.height);
  return canvas;
}

// Where a marked copy stands in the copy. It is drawn the way the photo is, alone, and looked for in the picture.
async function patchIn({ url, meta }, above, copy) {
  const drawing = decodeURIComponent(url.slice(url.indexOf(',') + 1));
  const alone = onlyOneIn(drawing, above);
  if (!alone) {
    return null;
  }
  const whole = sizeOf(meta);
  const canvas = await painted(asPicture(alone), { whole, part: { x: 0, y: 0, ...whole }, scale: 1 });
  const pixels = canvas.getContext('2d').getImageData(0, 0, whole.width, whole.height);
  return patchOf(pixels, { x: meta.contentX, y: meta.contentY }, copy);
}

// The patch of the nearest of the elements that paints anything of its own. Some never do, such as the rows of a table,
// which show in their cells, and the groups of a drawing.
async function nearestPatch(capture, elements, copy) {
  for (const [above, element] of elements.entries()) {
    const patch = await patchIn(capture, above, copy);
    if (patch) {
      return { patch, element };
    }
  }
  return null;
}

// A browser that can't make WebP answers with another type.
async function imageOf(canvas) {
  const webp = await canvas.convertToBlob({ type: 'image/webp', quality: QUALITY });
  return webp.type === 'image/webp' ? webp : canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY });
}

// A photo of the page around a thing, taken by drawing the page's own elements again inside the browser. What is drawn
// again is the element the page scrolls in: the body of a page that names no document type, the root of any other.
// The thing is found in the copy by painting element, or the nearest around it that paints anything, and isThing says
// that element is the thing itself. The area, the pin and the boxes are where the page has them. Returns nothing when
// none of them can be found in the copy or the photo is too big to keep.
export async function photoOf({ element, area, pin, boxes, isThing, marks }) {
  const { snapdom } = await import('/_fusen/vendor/snapdom.js');
  const sizes = sizesOf(document);
  const clip = widened(area, sizes);
  const elements = withHolders(element);
  const capture = await capturedWith(snapdom, scrollerOf(document), { clip, elements, marks });
  const found = await nearestPatch(capture, elements, clip);
  if (!found) {
    return null;
  }
  const back = { x: -clip.x, y: -clip.y };
  const seen = asShownWithin(found.element);
  const corner = { x: seen.left + scrollX - clip.x, y: seen.top + scrollY - clip.y };
  const lines = boxes.lines?.map((line) => moved(line, back));
  const real = { thing: moved(boxes.thing, back), ...(lines && { lines }) };
  const isItself = isThing && found.element === element;
  const placed = boxesInCopy(found.patch, { corner, boxes: real, isThing: isItself });
  const cut = areaAround(placed.thing, { x: pin.x + back.x, y: pin.y + back.y }, { screen: sizes.screen, page: clip });
  const { meta } = capture;
  const canvas = await painted(capture.url, {
    whole: sizeOf(meta),
    part: { ...cut, x: cut.x + meta.contentX, y: cut.y + meta.contentY },
    scale: Math.min(SHARPEST, WIDEST / cut.width),
    paper: PAPER,
  });
  const image = await imageOf(canvas);
  const size = { width: Math.round(cut.width), height: Math.round(cut.height) };
  return image.size > limits.photoKilobytes * 1024 ? null : { image, ...size, ...marksIn(cut, placed) };
}

// Whether the commented thing changed since its latest photo: it is gone or back, or it says something else. Both are of
// the page's content, the same in every window and under every pointer, which its looks are not. A thing that is not
// surely found may be another one.
export function isChangeDue({ isGap: wasGap, says: said }, { isGap, isSure, says }) {
  return isGap ? !wasGap : isSure === true && (wasGap || says !== said);
}

// Whether the page is photographed for what was asked: a first photo always, a change when it is due, and for links
// also a thing that is as it was.
export function isPhotoDue({ after, isForCopy, ...latest }, now) {
  return after === undefined || isChangeDue(latest, now) || (isForCopy === true && (now.isGap || now.isSure === true));
}
