import { BUBBLE_HEIGHT } from './styles.js';

const BAR_MARGIN = 12;
const BAR_BOTTOM = 16;
const POP_GAP = 8;

// What the bar keeps clear: itself, and what is docked on it.
const reachOf = (box) => box.reach ?? box;

// roomUnder is the empty room the page gets after its end, so its last line can scroll above the bar and what is docked
// on it. It follows their size, not where the bar sits, so moving the bar never changes the page's length.
export const roomUnder = (box) => (box ? Math.ceil(reachOf(box).height) + BAR_BOTTOM + POP_GAP : 0);

export const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

export function barBox(spot, bar, view) {
  const freeX = Math.max(0, view.width - bar.width - 2 * BAR_MARGIN);
  const freeY = Math.max(0, view.height - bar.height - BAR_MARGIN - BAR_BOTTOM);
  const fx = spot ? spot.fx : 0.5;
  const fy = spot ? spot.fy : 1;
  return {
    x: BAR_MARGIN + Math.round(freeX * clamp(fx, 0, 1)),
    y: BAR_MARGIN + Math.round(freeY * clamp(fy, 0, 1)),
    width: bar.width,
    height: bar.height,
  };
}

export function spotOf(x, y, bar, view) {
  const freeX = view.width - bar.width - 2 * BAR_MARGIN;
  const freeY = view.height - bar.height - BAR_MARGIN - BAR_BOTTOM;
  return {
    fx: freeX > 0 ? clamp((x - BAR_MARGIN) / freeX, 0, 1) : 0.5,
    fy: freeY > 0 ? clamp((y - BAR_MARGIN) / freeY, 0, 1) : 1,
  };
}

export function dockSide(box, view) {
  const middle = box.x + box.width / 2;
  if (middle < view.width / 3) {
    return 'left';
  }
  return middle > (2 * view.width) / 3 ? 'right' : 'center';
}

const isInTopHalf = (box, view) => box.y + box.height / 2 < view.height / 2;

export function dockStart(box, view) {
  const isBelow = isInTopHalf(box, view);
  return { isBelow, side: dockSide(box, view), edge: isBelow ? box.y + box.height + POP_GAP : box.y - POP_GAP };
}

const MIN_ROOM = 160;

export const roomAt = (dock, view) =>
  Math.max(MIN_ROOM, (dock.isBelow ? view.height - dock.edge : dock.edge) - BAR_MARGIN);

export function placePop(dock, box, view, size) {
  const wanted = {
    left: box.x,
    right: box.x + box.width - size.width,
    center: box.x + box.width / 2 - size.width / 2,
  }[dock.side];
  const left = clamp(wanted, BAR_MARGIN, view.width - size.width - BAR_MARGIN);
  const top = dock.edge - (dock.isBelow ? 0 : size.height);
  const edge = dock.edge + (dock.isBelow ? 1 : -1) * (size.height + POP_GAP);
  return { left, top, next: { ...dock, edge } };
}

const PIN_SIZE = 28;
const CARD_GAP = 10;
const EDGE_GAP = 8;
const RIGHT_EDGE_GAP = 12;
export const CARD_WIDTH = 320;
export const MIN_CARD = { width: 280, height: 220 };

// cardRoom is the part of the page a card may take: the window, less a gap at its edges and what the toolbar keeps
// clear. view is the whole of the page the window shows.
export const cardRoom = (scroll, view, clear) => ({
  left: scroll.x + EDGE_GAP,
  right: scroll.x + view.width - RIGHT_EDGE_GAP,
  top: scroll.y + clear.top + EDGE_GAP,
  bottom: scroll.y + view.height - clear.bottom - EDGE_GAP,
  view: { left: scroll.x, right: scroll.x + view.width, top: scroll.y, bottom: scroll.y + view.height },
});

// Whether any of a pin's height is in this stretch of the page. A pin stands above its point.
export const isSeenDown = (pin, top, bottom) => pin.y - PIN_SIZE < bottom && pin.y > top;

// roomBeside is the room a card is fitted into beside its pin: the room in the window while the pin is in the window.
// Along a direction the pin has scrolled out in, there is no limit, so the card stays beside the pin and the two are
// still together when the pin is scrolled back.
function roomBeside(pin, room) {
  const isInAcross = pin.x < room.view.right && pin.x + PIN_SIZE > room.view.left;
  const isInDown = isSeenDown(pin, room.view.top, room.view.bottom);
  return {
    left: isInAcross ? room.left : -Infinity,
    right: isInAcross ? room.right : Infinity,
    top: isInDown ? room.top : -Infinity,
    bottom: isInDown ? room.bottom : Infinity,
  };
}

export function cardBox(pin, size, room, side) {
  const fit = roomBeside(pin, room);
  const right = pin.x + PIN_SIZE + CARD_GAP;
  const isRight = side ? side === 'right' : right + size.width <= fit.right;
  const natural = pin.y - PIN_SIZE;
  const top = Math.max(fit.top, Math.min(natural, fit.bottom - size.height));
  return {
    left: Math.max(fit.left, isRight ? right : pin.x - size.width - CARD_GAP),
    top,
    width: size.width,
    height: size.height,
    natural,
    side: isRight ? 'right' : 'left',
    edge: top < natural ? 'top' : 'bottom',
  };
}

const BUBBLE_GAP = 8;

// bubbleTop places the Comment button of selected text, which lies from y down to bottom: above it, or under it where
// there is no room above. While any of the text is in the window, so is the button.
export function bubbleTop({ y, bottom }, room) {
  const above = y - BUBBLE_GAP - BUBBLE_HEIGHT;
  const isSeen = y < room.view.bottom && bottom > room.view.top;
  if (!isSeen) {
    return above;
  }
  return clamp(above < room.top ? bottom + BUBBLE_GAP : above, room.top, room.bottom - BUBBLE_HEIGHT);
}

// A pin hides another when it covers more than half of it.
const PIN_GAP = 4;
const doesHide = (a, b) => Math.abs(a.x - b.x) < PIN_SIZE / 2 && Math.abs(a.y - b.y) < PIN_SIZE / 2;

// clearOf moves a pin right, a pin's width at a time, until it hides none of the placed ones.
function clearOf(spot, placed) {
  const isHiding = placed.some((earlier) => doesHide(spot, earlier));
  return isHiding ? clearOf({ ...spot, x: spot.x + PIN_SIZE + PIN_GAP }, placed) : spot;
}

// fanOut places pins in order, so every thread on a shared spot has a pin of its own to see and click.
export function fanOut(points) {
  const placed = [];
  for (const point of points) {
    placed.push(clearOf(point, placed));
  }
  return placed;
}

// centredCard places the card of a thread with no pin on the page: at the top of the room, in the middle.
export function centredCard(size, room) {
  const top = room.top;
  return {
    left: Math.max(room.left, (room.left + room.right - size.width) / 2),
    top,
    width: size.width,
    height: size.height,
    natural: top,
    side: 'right',
    edge: 'bottom',
  };
}

// fitCard keeps a card's saved size within the room: beside its pin, or anywhere in the room when it has none.
export function fitCard(size, room, pin) {
  const widest = pin
    ? Math.max(room.right - (pin.x + PIN_SIZE + CARD_GAP), pin.x - CARD_GAP - room.left)
    : room.right - room.left;
  return {
    width: Math.max(MIN_CARD.width, Math.min(size.width, widest)),
    height: Math.max(MIN_CARD.height, Math.min(size.height, room.bottom - room.top)),
  };
}

export function resizedCard(start, move, room) {
  const isRightFree = start.side === 'right';
  const isBottomFree = start.edge === 'bottom';
  const right = start.left + start.width;
  const bottom = start.top + start.height;
  const width = clamp(
    start.width + (isRightFree ? move.x : -move.x),
    MIN_CARD.width,
    isRightFree ? room.right - start.left : right - room.left,
  );
  const height = isBottomFree
    ? clamp(start.height + move.y, MIN_CARD.height, room.bottom - start.top)
    : clamp(start.height - move.y, Math.max(MIN_CARD.height, bottom - start.natural), bottom - room.top);
  return {
    ...start,
    width,
    height,
    left: isRightFree ? start.left : right - width,
    top: isBottomFree ? start.top : bottom - height,
  };
}

export function unionOf(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export const roomForBar = (box, view) =>
  keepClear(box && { x: box.x, y: box.y, width: box.width, height: box.height }, view);

export function keepClear(box, view) {
  if (!box) {
    return { top: 0, bottom: 0 };
  }
  const reach = reachOf(box);
  return isInTopHalf(box, view)
    ? { top: reach.y + reach.height + POP_GAP, bottom: 0 }
    : { top: 0, bottom: view.height - reach.y + POP_GAP };
}
