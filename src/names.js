// @ts-check
// Crew names, built from syllables so every run gets new ones.

const FIRST = ['ka', 'ri', 'to', 'mi', 'sa', 'no', 'el', 'va', 'jo', 'ta', 'ne', 'lu', 'da', 'zo', 'be', 'ar', 'is', 'or', 'fen', 'mar'];
const MID = ['', '', 'n', 'l', 'r', 'ra', 'li', 'na', 'do', 've'];
const LAST = ['a', 'o', 'is', 'en', 'ar', 'el', 'y', 'ix', 'us', 'ia', 'on', 'e'];

/** @param {() => number} rng */
export function crewName(rng = Math.random) {
  const pick = (/** @type {string[]} */ a) => a[Math.floor(rng() * a.length)];
  const n = pick(FIRST) + pick(MID) + pick(LAST);
  return n[0].toUpperCase() + n.slice(1);
}
