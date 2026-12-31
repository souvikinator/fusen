const MINUTE = 60_000;
const NOW = Date.now();
const ago = (minutes) => new Date(NOW - minutes * MINUTE).toISOString();

const comment = (author, body, minutes, more = {}) => ({
  id: `made-up-${minutes}`,
  author,
  body,
  status: 'posted',
  createdAt: ago(minutes),
  replies: [],
  ...more,
});
const guest = (guestName, body, minutes, more = {}) => comment('guest', body, minutes, { guestName, ...more });

// What two teammates left on the report before you came.
export const THREADS = [
  guest('Maya', 'So small carts were fine?', 26, {
    anchor: { selector: '#impact tbody tr:nth-of-type(1) td:nth-of-type(1)', x: 0.92, y: 0.5 },
    replies: [guest('Ravi', 'Almost: 37 of 24,900.', 24)],
  }),
  guest('Ravi', 'The second one is faster. Why not that?', 18, {
    anchor: { selector: '#options .options > div:nth-of-type(2) dl', x: 0.9, y: 0.2 },
    replies: [
      comment(
        'agent',
        'It can sell something that ran out in the last 30 seconds. One query per cart always has the right count.',
        17,
      ),
    ],
  }),
];

// Who opens your link once you look at sharing, and what they ask.
export const VISIT = {
  person: { key: 'maya', role: 'guest', name: 'Maya', where: 'cloudflare' },
  thread: guest('Maya', 'Why did it take that long?', 0, { anchor: { selector: '#mins > .big', x: 0.62, y: 0.4 } }),
};
