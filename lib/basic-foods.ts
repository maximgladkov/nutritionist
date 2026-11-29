import { BASIC_CATALOGUE } from "./basic-foods/catalogue.ts";
import { BASIC_FOOD_LANGS, type BasicFamily, type BasicFoodLang, type BasicVariant } from "./basic-foods/types.ts";

// Finds the plain food a search means ("мандарин", "Äpfel", "chiken breast") in the basic-foods
// catalogue, in any app language. Precision comes first: the card it feeds sits above every other
// result, so a query only matches a name people really use for the food, a light inflection or
// typo of one, or the start of one that only a few foods share. There is no loose fuzzy matching:
// trigram similarity let "рис" find "грис" and "Ei" find "Eiskaffee".

export type BasicMatchKind = "exact" | "inflected" | "typo" | "prefix";

export type BasicMatch = {
  family: BasicFamily;
  kind: BasicMatchKind;
  // The forms to show, the one the query named first.
  variants: BasicVariant[];
};

const MAX_FAMILIES = 3;
const MAX_VARIANTS = 3;
const MIN_PREFIX_LENGTH = 4;
const PREFIX_SHARE = 0.75;

// Letters folded the way NFD can't: "œuf" is typed as "oeuf", "Straße" as "strasse".
const SPECIAL_LETTERS: Record<string, string> = {
  æ: "ae", đ: "d", ð: "d", ı: "i", ł: "l", ø: "o", œ: "oe", ß: "ss", þ: "th",
};

// Lowercase, without accents (é→e, ё→е, й→и, ї→і), punctuation as spaces. Only Latin, Greek and
// Cyrillic lose their marks: Japanese dakuten (ご) and Hangul syllables keep theirs.
export function foldName(value: string): string {
  let out = "";
  for (const char of value.toLowerCase()) {
    const special = SPECIAL_LETTERS[char];
    if (special) {
      out += special;
      continue;
    }
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x0530) {
      out += char.normalize("NFD").replace(/\p{M}/gu, "");
    } else {
      out += char.normalize("NFC");
    }
  }
  return out
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

// Latin and Cyrillic words are typed letter by letter, so typos are likely; CJK words are picked
// from the keyboard's suggestions, so they're compared exactly.
function isAlphabetic(word: string): boolean {
  return /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\d]+$/u.test(word);
}

type AliasEntry = {
  family: BasicFamily;
  lang: BasicFoodLang;
  tokens: string[];
  variant: BasicVariant | null;
  folded: string;
};

export function splitNames(names: string): string[] {
  return names
    .split("|")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

type CatalogueIndex = { byKey: Map<string, AliasEntry[]>; entries: AliasEntry[]; words: Set<string> };

function sortedKey(tokens: readonly string[]): string {
  return [...tokens].sort().join(" ");
}

export function buildIndex(catalogue: readonly BasicFamily[]): CatalogueIndex {
  const entries: AliasEntry[] = [];
  const add = (family: BasicFamily, variant: BasicVariant | null, lang: BasicFoodLang, name: string) => {
    const folded = foldName(name);
    if (!folded) return;
    entries.push({ family, folded, lang, tokens: folded.split(" "), variant });
  };
  for (const family of catalogue) {
    for (const lang of BASIC_FOOD_LANGS) {
      for (const name of splitNames(family.names[lang] ?? "")) add(family, null, lang, name);
      for (const variant of family.variants) {
        for (const name of splitNames(variant.names[lang] ?? "")) add(family, variant, lang, name);
      }
    }
  }
  const byKey = new Map<string, AliasEntry[]>();
  for (const entry of entries) {
    for (const key of new Set([entry.folded, sortedKey(entry.tokens)])) {
      const list = byKey.get(key) ?? [];
      list.push(entry);
      byKey.set(key, list);
    }
  }
  return { byKey, entries, words: new Set(entries.flatMap((entry) => entry.tokens)) };
}

let defaultIndex: CatalogueIndex | undefined;
function catalogueIndex(): CatalogueIndex {
  defaultIndex ??= buildIndex(BASIC_CATALOGUE);
  return defaultIndex;
}

// Edits a word may be off by and still mean the same food: none up to 3 letters ("рис", "ei"),
// one up to 8, two beyond.
function allowedEdits(length: number): number {
  if (length <= 3) return 0;
  if (length <= 8) return 1;
  return 2;
}

// Optimal string alignment distance (Levenshtein plus swapped neighbours), stopping past `max`.
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const left = [...a];
  const right = [...b];
  let previousPrevious: number[] = [];
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      let value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        value = Math.min(value, previousPrevious[j - 2]! + 1);
      }
      current[j] = value;
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return max + 1;
    previousPrevious = previous;
    previous = current;
  }
  return previous[right.length]!;
}

// Endings that make a Latin-script word plural or inflected ("Äpfeln", "mandarinas"). Cyrillic
// endings vary too much to list, and brands in Cyrillic are rare, so any two letters count there.
const LATIN_ENDINGS = new Set(["s", "es", "e", "n", "en", "er", "ns"]);

// "aple" → "apple", "chiken" → "chicken", "brest" → "breast": one letter missing, one too many, or
// two swapped. Short words only allow these, never a different letter, which turns brands into
// foods ("Mars" → "mais", "Oreo" → "orzo").
function oneGapOrSwap(a: string, b: string): boolean {
  const left = [...a];
  const right = [...b];
  if (left.length === right.length) {
    const diff = left.flatMap((char, index) => (char === right[index] ? [] : [index]));
    return diff.length === 2 && diff[1] === diff[0]! + 1 && left[diff[0]!] === right[diff[1]!] && left[diff[1]!] === right[diff[0]!];
  }
  const [short, long] = left.length < right.length ? [left, right] : [right, left];
  if (long.length - short.length !== 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i += 1;
  return short.slice(i).join("") === long.slice(i + 1).join("");
}

// How far a typed word is from a catalogue word: 0 the same, null not the same word. Brands sit
// close to food words ("Milka", "Nespresso", "Corny"), so everything beyond the exact word is
// narrow: the first letter must be right, an inflection is a known ending on a word of five or
// more letters, and a typo is one slip in a word of four to eight letters (only a gap or a swap
// below six), two beyond.
function wordDistance(name: string, typed: string): { edits: number; kind: "exact" | "inflected" | "typo" } | null {
  if (name === typed) return { edits: 0, kind: "exact" };
  if (!isAlphabetic(name) || !isAlphabetic(typed)) return null;
  const nameChars = [...name];
  const typedChars = [...typed];
  if (nameChars[0] !== typedChars[0]) return null;
  const cyrillic = /\p{Script=Cyrillic}/u.test(name);
  if (nameChars.length >= 5 && typed.startsWith(name)) {
    const ending = typedChars.slice(nameChars.length).join("");
    if (cyrillic ? ending.length <= 2 : LATIN_ENDINGS.has(ending)) {
      return { edits: ending.length, kind: "inflected" };
    }
  }
  const shortest = Math.min(nameChars.length, typedChars.length);
  const max = allowedEdits(shortest);
  if (max === 0) return null;
  // Cyrillic: any slip ("мандорин"); brands are rarely written in it. Latin: only a gap or a
  // swap inside the word, since one changed or added letter is how brands look like food
  // ("Muller" → mullet, "Castagno" → castagne, "Milka" → milk).
  if (cyrillic) {
    const edits = editDistance(name, typed, max);
    return edits <= max ? { edits, kind: "typo" } : null;
  }
  if (typed.startsWith(name)) return null;
  // Under six letters only a missing one ("aple"): a swapped or extra letter there is more often
  // another word ("Rios", "Frigo", "Sotya") than a slip.
  if (shortest < 6 && typedChars.length >= nameChars.length) return null;
  return oneGapOrSwap(name, typed) ? { edits: 1, kind: "typo" } : null;
}

type Hit = { cost: number; entry: AliasEntry; kind: BasicMatchKind };

function exactHits(index: CatalogueIndex, folded: string): Hit[] {
  const tokens = folded.split(" ");
  const found = index.byKey.get(folded) ?? index.byKey.get(sortedKey(tokens)) ?? [];
  return found.map((entry) => ({ cost: 0, entry, kind: "exact" as const }));
}

// Same words in any order, each one the same, inflected or slightly misspelt.
function nearHits(index: CatalogueIndex, tokens: readonly string[]): Hit[] {
  const typed = [...tokens].sort();
  const hits: Hit[] = [];
  for (const entry of index.entries) {
    if (entry.tokens.length !== typed.length) continue;
    const names = [...entry.tokens].sort();
    let cost = 0;
    let kind: BasicMatchKind = "inflected";
    let ok = true;
    for (let i = 0; i < names.length; i += 1) {
      const distance = wordDistance(names[i]!, typed[i]!);
      if (!distance) {
        ok = false;
        break;
      }
      cost += distance.edits;
      if (distance.kind === "typo") kind = "typo";
    }
    if (ok) hits.push({ cost, entry, kind });
  }
  if (hits.length === 0) return [];
  const best = Math.min(...hits.map((hit) => hit.cost));
  const closest = hits.filter((hit) => hit.cost === best);
  // A typo close to several foods ("coca": cocoa, cola, coconut) means none of them for sure.
  const typoFamilies = new Set(closest.filter((hit) => hit.kind === "typo").map((hit) => hit.entry.family.id));
  return typoFamilies.size > 1 ? [] : closest;
}

// The start of a name, while it's still being typed: "мандари", "chicken bre". Only when the
// start is shared by a few foods at most, so "ma" doesn't put a mango card above everything.
function prefixHits(index: CatalogueIndex, folded: string): Hit[] {
  const minimum = isAlphabetic(folded.replace(/ /g, "")) ? MIN_PREFIX_LENGTH : 2;
  if ([...folded].length < minimum) return [];
  // Every word already typed in full ("cheese", "сыр") isn't the start of something longer:
  // those words name no one food on purpose, so "cheese" mustn't become "cheese slices".
  if (folded.split(" ").every((word) => index.words.has(word))) return [];
  // Most of the name, not its first syllable: "мандари" is a tangerine on its way, "Alba" isn't
  // an apricot ("albaricoque") and "Château" isn't a steak.
  const typedLength = [...folded].length;
  const hits = index.entries
    .filter((entry) => entry.folded.startsWith(folded) && typedLength >= PREFIX_SHARE * [...entry.folded].length)
    .map((entry) => ({ cost: [...entry.folded].length, entry, kind: "prefix" as const }));
  const families = new Set(hits.map((hit) => hit.entry.family.id));
  return families.size > 0 && families.size <= MAX_FAMILIES ? hits : [];
}

function variantsFor(family: BasicFamily, named: readonly BasicVariant[]): BasicVariant[] {
  const ordered = [...named, ...family.variants.filter((variant) => !named.includes(variant))];
  return ordered.slice(0, MAX_VARIANTS);
}

// Hits grouped by food: foods named in the user's language first, then the closest. One food
// shows its forms; several show their first form each.
function toMatches(hits: readonly Hit[], lang: BasicFoodLang | undefined): BasicMatch[] {
  const byFamily = new Map<string, { best: Hit; hits: Hit[] }>();
  for (const hit of hits) {
    const group = byFamily.get(hit.entry.family.id);
    if (!group) byFamily.set(hit.entry.family.id, { best: hit, hits: [hit] });
    else {
      group.hits.push(hit);
      if (hit.cost < group.best.cost) group.best = hit;
    }
  }
  const groups = [...byFamily.values()].sort((left, right) => {
    const leftLocal = left.hits.some((hit) => hit.entry.lang === lang) ? 0 : 1;
    const rightLocal = right.hits.some((hit) => hit.entry.lang === lang) ? 0 : 1;
    return leftLocal - rightLocal || left.best.cost - right.best.cost;
  });
  const single = groups.length === 1;
  return groups.slice(0, MAX_FAMILIES).map(({ best, hits: familyHits }) => {
    const family = best.entry.family;
    const cheapest = Math.min(...familyHits.map((hit) => hit.cost));
    // A name of the food itself (not of one form) means its usual form, first in the catalogue.
    const namesFamily = familyHits.some((hit) => hit.cost === cheapest && hit.entry.variant === null);
    const named = namesFamily
      ? []
      : [...new Set(familyHits.filter((hit) => hit.cost === cheapest).flatMap((hit) => (hit.entry.variant ? [hit.entry.variant] : [])))];
    const variants = variantsFor(family, named);
    return { family, kind: best.kind, variants: single ? variants : variants.slice(0, 1) };
  });
}

export function matchBasicFoods(
  query: string,
  options: { catalogue?: readonly BasicFamily[]; lang?: BasicFoodLang } = {},
): BasicMatch[] {
  const index = options.catalogue ? buildIndex(options.catalogue) : catalogueIndex();
  const folded = foldName(query);
  if (!folded) return [];
  const tokens = folded.split(" ");
  const exact = exactHits(index, folded);
  if (exact.length > 0) return toMatches(exact, options.lang);
  const near = nearHits(index, tokens);
  if (near.length > 0) {
    // A typo of one food that is also the start of another's name ("coca": cocoa, or "coca
    // cola" on its way) could be either, so neither gets the card.
    const families = new Set(near.map((hit) => hit.entry.family.id));
    const typo = near.some((hit) => hit.kind === "typo");
    const startsOther = typo && index.entries.some((entry) => !families.has(entry.family.id) && entry.folded.startsWith(folded));
    return startsOther ? [] : toMatches(near, options.lang);
  }
  const prefix = prefixHits(index, folded);
  return prefix.length > 0 ? toMatches(prefix, options.lang) : [];
}

export function displayName(names: Record<BasicFoodLang, string>, lang: BasicFoodLang): string {
  return splitNames(names[lang] ?? "")[0] ?? splitNames(names.en)[0] ?? "";
}

export function findBasicVariant(id: string): { family: BasicFamily; variant: BasicVariant } | null {
  for (const family of BASIC_CATALOGUE) {
    const variant = family.variants.find((entry) => entry.id === id);
    if (variant) return { family, variant };
  }
  return null;
}

// The household portion of the plain food a name means, for "1 serving of banana" with no serving
// size given: 1 banana is its medium portion in grams, not an error the model answers by writing the
// whole meal again. Only a name people use for one food, or an inflection of one: a typo or the start
// of a name doesn't pick someone's portion.
export function basicPortion(name: string): { grams: number; unit: "g" | "ml" } | null {
  const matches = matchBasicFoods(name);
  const match = matches.length === 1 ? matches[0] : undefined;
  if (!match || (match.kind !== "exact" && match.kind !== "inflected")) return null;
  const portion = match.variants[0]?.portion;
  return portion ? { grams: portion.grams, unit: match.family.basis ?? "g" } : null;
}
