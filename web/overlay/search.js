// How many of its first letters a text is looked for by while nothing of it fits.
const HEAD = 8;

// For each letter of the words, how many of the first letters stand right before and with it too.
function repeatsOf(words) {
  const repeats = new Int32Array(words.length);
  for (let at = 1, fits = 0; at < words.length; at++) {
    while (fits > 0 && words[fits] !== words[at]) {
      fits = repeats[fits - 1];
    }
    fits += words[fits] === words[at] ? 1 : 0;
    repeats[at] = fits;
  }
  return repeats;
}

// Where in a text the words start, also where one place runs into the next, or in a list a run of its items. No letter is
// looked at again and again, whatever the two say (Knuth, Morris and Pratt's search): a collaborator's comment brings
// both.
export function startsOf(words, text) {
  const repeats = repeatsOf(words);
  const head = Array.isArray(words) ? words[0] : words.slice(0, HEAD);
  const starts = [];
  let fits = 0;
  let at = text.indexOf(head);
  while (at !== -1 && at < text.length) {
    while (fits > 0 && words[fits] !== text[at]) {
      fits = repeats[fits - 1];
    }
    fits += words[fits] === text[at] ? 1 : 0;
    if (fits === words.length) {
      starts.push(at + 1 - fits);
      fits = repeats[fits - 1];
    }
    at = fits === 0 ? text.indexOf(head, at + 1) : at + 1;
  }
  return starts;
}
