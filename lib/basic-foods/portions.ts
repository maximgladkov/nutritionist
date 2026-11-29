import type { BasicFoodLang, PortionUnit } from "./types.ts";

// How a household portion reads in each language, before its weight: "1 medium (88 g)".
export const PORTION_WORDS: Record<PortionUnit, Record<BasicFoodLang, string>> = {
  piece: { de: "1 Stück", en: "1 piece", es: "1 unidad", fr: "1 pièce", it: "1 pezzo", ja: "1個", ko: "1개", nl: "1 stuk", pl: "1 szt.", pt: "1 unidade", ru: "1 шт.", tr: "1 adet", uk: "1 шт." },
  // Sizes agree with a unit noun, not with the food, whose gender varies (яблоко, груша, банан):
  // "1 unidad mediana", "1 pièce moyenne". Russian and Ukrainian say "1 шт." and let the grams
  // tell the size.
  small: { de: "1 kleines Stück", en: "1 small", es: "1 unidad pequeña", fr: "1 petite pièce", it: "1 pezzo piccolo", ja: "小1個", ko: "작은 것 1개", nl: "1 klein stuk", pl: "1 mała szt.", pt: "1 unidade pequena", ru: "1 шт.", tr: "1 küçük", uk: "1 шт." },
  medium: { de: "1 mittelgroßes Stück", en: "1 medium", es: "1 unidad mediana", fr: "1 pièce moyenne", it: "1 pezzo medio", ja: "中1個", ko: "중간 크기 1개", nl: "1 middelgroot stuk", pl: "1 średnia szt.", pt: "1 unidade média", ru: "1 шт.", tr: "1 orta boy", uk: "1 шт." },
  large: { de: "1 großes Stück", en: "1 large", es: "1 unidad grande", fr: "1 grosse pièce", it: "1 pezzo grande", ja: "大1個", ko: "큰 것 1개", nl: "1 groot stuk", pl: "1 duża szt.", pt: "1 unidade grande", ru: "1 шт.", tr: "1 büyük", uk: "1 шт." },
  slice: { de: "1 Scheibe", en: "1 slice", es: "1 rebanada", fr: "1 tranche", it: "1 fetta", ja: "1枚", ko: "1조각", nl: "1 plak", pl: "1 plaster", pt: "1 fatia", ru: "1 ломтик", tr: "1 dilim", uk: "1 скибка" },
  cup: { de: "1 Tasse", en: "1 cup", es: "1 taza", fr: "1 tasse", it: "1 tazza", ja: "1カップ", ko: "1컵", nl: "1 kopje", pl: "1 szklanka", pt: "1 xícara", ru: "1 чашка", tr: "1 su bardağı", uk: "1 чашка" },
  glass: { de: "1 Glas", en: "1 glass", es: "1 vaso", fr: "1 verre", it: "1 bicchiere", ja: "コップ1杯", ko: "1잔", nl: "1 glas", pl: "1 szklanka", pt: "1 copo", ru: "1 стакан", tr: "1 bardak", uk: "1 склянка" },
  tbsp: { de: "1 EL", en: "1 tbsp", es: "1 cucharada", fr: "1 c. à soupe", it: "1 cucchiaio", ja: "大さじ1", ko: "1큰술", nl: "1 el", pl: "1 łyżka", pt: "1 colher de sopa", ru: "1 ст. л.", tr: "1 yemek kaşığı", uk: "1 ст. л." },
  tsp: { de: "1 TL", en: "1 tsp", es: "1 cucharadita", fr: "1 c. à café", it: "1 cucchiaino", ja: "小さじ1", ko: "1작은술", nl: "1 tl", pl: "1 łyżeczka", pt: "1 colher de chá", ru: "1 ч. л.", tr: "1 tatlı kaşığı", uk: "1 ч. л." },
  handful: { de: "1 Handvoll", en: "1 handful", es: "1 puñado", fr: "1 poignée", it: "1 manciata", ja: "ひとつかみ", ko: "한 줌", nl: "1 handje", pl: "1 garść", pt: "1 punhado", ru: "1 горсть", tr: "1 avuç", uk: "1 жменя" },
  serving: { de: "1 Portion", en: "1 serving", es: "1 ración", fr: "1 portion", it: "1 porzione", ja: "1人前", ko: "1인분", nl: "1 portie", pl: "1 porcja", pt: "1 porção", ru: "1 порция", tr: "1 porsiyon", uk: "1 порція" },
  clove: { de: "1 Zehe", en: "1 clove", es: "1 diente", fr: "1 gousse", it: "1 spicchio", ja: "1片", ko: "1쪽", nl: "1 teentje", pl: "1 ząbek", pt: "1 dente", ru: "1 зубчик", tr: "1 diş", uk: "1 зубчик" },
  fillet: { de: "1 Filet", en: "1 fillet", es: "1 filete", fr: "1 filet", it: "1 filetto", ja: "1切れ", ko: "1토막", nl: "1 filet", pl: "1 filet", pt: "1 filé", ru: "1 филе", tr: "1 fileto", uk: "1 філе" },
  bunch: { de: "1 Bund", en: "1 bunch", es: "1 manojo", fr: "1 botte", it: "1 mazzetto", ja: "1束", ko: "1단", nl: "1 bosje", pl: "1 pęczek", pt: "1 maço", ru: "1 пучок", tr: "1 demet", uk: "1 пучок" },
  can: { de: "1 Dose", en: "1 can", es: "1 lata", fr: "1 boîte", it: "1 lattina", ja: "1缶", ko: "1캔", nl: "1 blik", pl: "1 puszka", pt: "1 lata", ru: "1 банка", tr: "1 kutu", uk: "1 банка" },
};

const GRAM: Record<BasicFoodLang, { g: string; ml: string }> = {
  de: { g: "g", ml: "ml" }, en: { g: "g", ml: "ml" }, es: { g: "g", ml: "ml" }, fr: { g: "g", ml: "ml" },
  it: { g: "g", ml: "ml" }, ja: { g: "g", ml: "ml" }, ko: { g: "g", ml: "ml" }, nl: { g: "g", ml: "ml" },
  pl: { g: "g", ml: "ml" }, pt: { g: "g", ml: "ml" }, ru: { g: "г", ml: "мл" }, tr: { g: "g", ml: "ml" },
  uk: { g: "г", ml: "мл" },
};

export function amountLabel(amount: number, basis: "g" | "ml", lang: BasicFoodLang): string {
  return `${amount} ${GRAM[lang][basis]}`;
}

export function portionLabel(unit: PortionUnit, grams: number, basis: "g" | "ml", lang: BasicFoodLang): string {
  return `${PORTION_WORDS[unit][lang]} (${amountLabel(grams, basis, lang)})`;
}
