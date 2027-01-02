// Go parses everything after `export default` as JSON: keep it strict JSON.
export default {
  "guestNameRunes": 40,
  "takenNames": ["owner", "agent", "you"],
  "commentRunes": 5000,
  "anchor": {
    "quote": 2000,
    "prefix": 200,
    "suffix": 200,
    "selector": 1000,
    "text": 200,
    "frame": 1000,
    "tag": 100,
    "said": 16
  },
  "anchorOpens": { "count": 4, "runes": 1000 },
  "anchorMeasuredFrom": ["piece", "block", "box"],
  "readingKilobytes": 1024,
  "placeKilobytes": 64,
  "placeLevels": 4,
  "pageKilobytes": 8192,
  "photoKilobytes": 512,
  "photoSide": 8192,
  "photoLines": 200,
  "photoKeyRunes": 16,
  "waitingDays": 30,
  "page": {
    "commentsPerMinute": 120,
    "commentsPerPage": 2000,
    "tabsPerPage": 1000,
    "commentsPerGuestPerMinute": 20,
    "commentsPerGuest": 200,
    "tabsPerGuest": 10
  }
};
