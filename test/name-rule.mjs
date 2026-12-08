// A helper, not a test file: no test() calls. Shared by every test that scans shipped text.
const OWNER = 'Bre' + 'tt' + 'Nye';
const WORDS = ['bre' + 'tt', 'crew' + 'tracks'];
const OWN_URL = new RegExp(`github\\.com/${OWNER}/desk(\\.git)?`, 'gi');
const HOME = /c:[\\/]users[\\/](?!someone\b)/i;

/** Returns the forbidden things found in text, after removing the repo's own URL. */
export function personalHits(text) {
  const t = text.replace(OWN_URL, '');
  return [...WORDS.filter((w) => t.toLowerCase().includes(w)), ...(HOME.test(t) ? ['home folder'] : [])];
}
