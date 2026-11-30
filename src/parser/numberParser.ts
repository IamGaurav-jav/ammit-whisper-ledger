const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

const WORD_UNITS: Record<string, number> = {
  zero: 0,
  shunya: 0,
  'शून्य': 0,
  ek: 1,
  one: 1,
  'एक': 1,
  do: 2,
  two: 2,
  'दो': 2,
  teen: 3,
  tin: 3,
  three: 3,
  'तीन': 3,
  char: 4,
  chaar: 4,
  four: 4,
  'चार': 4,
  panch: 5,
  paanch: 5,
  five: 5,
  'पांच': 5,
  'पाँच': 5,
  chhe: 6,
  che: 6,
  six: 6,
  'छह': 6,
  'छे': 6,
  saat: 7,
  sat: 7,
  seven: 7,
  'सात': 7,
  aath: 8,
  ath: 8,
  eight: 8,
  'आठ': 8,
  nau: 9,
  nine: 9,
  'नौ': 9,
  das: 10,
  ten: 10,
  'दस': 10,
  gyarah: 11,
  eleven: 11,
  'ग्यारह': 11,
  barah: 12,
  twelve: 12,
  'बारह': 12,
  terah: 13,
  thirteen: 13,
  'तेरह': 13,
  chaudah: 14,
  fourteen: 14,
  'चौदह': 14,
  pandrah: 15,
  fifteen: 15,
  'पंद्रह': 15,
  'पन्द्रह': 15,
  solah: 16,
  sixteen: 16,
  'सोलह': 16,
  satrah: 17,
  seventeen: 17,
  'सत्रह': 17,
  atharah: 18,
  eighteen: 18,
  'अठारह': 18,
  unnis: 19,
  nineteen: 19,
  'उन्नीस': 19,
  bees: 20,
  bis: 20,
  twenty: 20,
  'बीस': 20,
  ikkees: 21,
  'इक्कीस': 21,
  baais: 22,
  'बाईस': 22,
  teis: 23,
  'तेईस': 23,
  chaubis: 24,
  'चौबीस': 24,
  pachchis: 25,
  pachis: 25,
  'पच्चीस': 25,
  chhabbis: 26,
  'छब्बीस': 26,
  sattais: 27,
  'सत्ताईस': 27,
  atthais: 28,
  'अट्ठाईस': 28,
  untis: 29,
  'उनतीस': 29,
  tees: 30,
  thirty: 30,
  'तीस': 30,
  paintees: 35,
  'पैंतीस': 35,
  chalis: 40,
  chaalis: 40,
  forty: 40,
  'चालीस': 40,
  paintalis: 45,
  'पैंतालीस': 45,
  pachaas: 50,
  pachas: 50,
  fifty: 50,
  'पचास': 50,
  pachpan: 55,
  'पचपन': 55,
  saath: 60,
  sixty: 60,
  'साठ': 60,
  painsath: 65,
  'पैंसठ': 65,
  sattar: 70,
  seventy: 70,
  'सत्तर': 70,
  pachhattar: 75,
  'पचहत्तर': 75,
  assi: 80,
  eighty: 80,
  'अस्सी': 80,
  pachasi: 85,
  'पचासी': 85,
  nabbe: 90,
  ninety: 90,
  'नब्बे': 90,
  pachaanbe: 95,
  'पचानवे': 95,
};

const MULTIPLIERS: Record<string, number> = {
  sau: 100,
  hundred: 100,
  'सौ': 100,
  hazaar: 1000,
  hajar: 1000,
  thousand: 1000,
  'हज़ार': 1000,
  'हजार': 1000,
};

const HALF_PREFIXES: Record<string, number> = {
  dedh: 1.5,
  'डेढ़': 1.5,
  'डेढ़': 1.5,
  dhai: 2.5,
  adhai: 2.5,
  'ढाई': 2.5,
};

export interface ExtractedNumber {
  value: number;
  raw: string;
  startIndex: number;
  endIndex: number;
}

export function normalizeDevanagariDigits(text: string): string {
  return text.replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] ?? ch);
}

/**
 * Extracts numeric expressions (digits, Hinglish words, Devanagari number words,
 * and compounds like "दो सौ पचास" -> 250 or "100") in left-to-right order.
 */
export function extractNumbers(input: string): ExtractedNumber[] {
  const normalized = normalizeDevanagariDigits(input);
  const tokenRegex = /[\p{L}\p{M}\d]+(?:[.,]\d+)?/gu;
  const tokens: Array<{ raw: string; lower: string; start: number; end: number }> = [];

  for (const match of normalized.matchAll(tokenRegex)) {
    const raw = match[0];
    const start = match.index ?? 0;
    tokens.push({
      raw,
      lower: raw.toLowerCase(),
      start,
      end: start + raw.length,
    });
  }

  const results: ExtractedNumber[] = [];
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    // Direct numeric literal, e.g., 50, 100, 250.5
    if (/^\d+(?:[.,]\d+)?$/.test(tok.raw)) {
      const numeric = Number.parseFloat(tok.raw.replace(',', ''));
      if (Number.isFinite(numeric)) {
        // Handle hybrid like "2 सौ" -> 200 or "5 hazaar" -> 5000
        const nextTok = tokens[i + 1];
        if (nextTok && MULTIPLIERS[nextTok.lower] !== undefined) {
          let total = numeric * MULTIPLIERS[nextTok.lower];
          let endIdx = nextTok.end;
          let consumed = 2;

          // Handle trailing unit/tens e.g. "1 sau 50" -> 150
          const thirdTok = tokens[i + 2];
          if (thirdTok) {
            if (/^\d+$/.test(thirdTok.raw)) {
              total += Number.parseInt(thirdTok.raw, 10);
              endIdx = thirdTok.end;
              consumed = 3;
            } else if (WORD_UNITS[thirdTok.lower] !== undefined) {
              total += WORD_UNITS[thirdTok.lower];
              endIdx = thirdTok.end;
              consumed = 3;
            }
          }

          results.push({
            value: total,
            raw: normalized.slice(tok.start, endIdx),
            startIndex: tok.start,
            endIndex: endIdx,
          });
          i += consumed;
          continue;
        }

        results.push({
          value: numeric,
          raw: tok.raw,
          startIndex: tok.start,
          endIndex: tok.end,
        });
      }
      i += 1;
      continue;
    }

    // Half prefixes like "dedh sau" (150) or "dhai hazaar" (2500)
    if (HALF_PREFIXES[tok.lower] !== undefined) {
      const nextTok = tokens[i + 1];
      if (nextTok && MULTIPLIERS[nextTok.lower] !== undefined) {
        const value = HALF_PREFIXES[tok.lower] * MULTIPLIERS[nextTok.lower];
        results.push({
          value,
          raw: normalized.slice(tok.start, nextTok.end),
          startIndex: tok.start,
          endIndex: nextTok.end,
        });
        i += 2;
        continue;
      }
    }

    // Standalone multiplier like "sau" (100) or "hazaar" (1000), optionally followed by units e.g. "सौ पचास" -> 150
    if (MULTIPLIERS[tok.lower] !== undefined) {
      let total = MULTIPLIERS[tok.lower];
      let endIdx = tok.end;
      let consumed = 1;

      const nextTok = tokens[i + 1];
      if (nextTok) {
        if (/^\d+$/.test(nextTok.raw)) {
          total += Number.parseInt(nextTok.raw, 10);
          endIdx = nextTok.end;
          consumed = 2;
        } else if (WORD_UNITS[nextTok.lower] !== undefined) {
          total += WORD_UNITS[nextTok.lower];
          endIdx = nextTok.end;
          consumed = 2;
        }
      }

      results.push({
        value: total,
        raw: normalized.slice(tok.start, endIdx),
        startIndex: tok.start,
        endIndex: endIdx,
      });
      i += consumed;
      continue;
    }

    // Word unit/tens, possibly followed by multiplier + trailing unit: e.g., "दो सौ पचास" -> 250
    if (WORD_UNITS[tok.lower] !== undefined) {
      // Avoid misreading Hindi conjunction/pronoun "no" ("नहीं/no") when not followed by money/number context?
      // Wait: English "no" is handled carefully in ledgerParser; keep "no" out or only allow "nau" for 9.
      if (tok.lower === 'no') {
        i += 1;
        continue;
      }

      let current = WORD_UNITS[tok.lower];
      let endIdx = tok.end;
      let consumed = 1;

      // Support compound thousands + hundreds + tens: e.g. "ek hazaar do sau pachaas"
      while (tokens[i + consumed]) {
        const lookahead = tokens[i + consumed];
        if (MULTIPLIERS[lookahead.lower] !== undefined) {
          const mult = MULTIPLIERS[lookahead.lower];
          if (mult === 1000) {
            current = current * 1000;
            endIdx = lookahead.end;
            consumed += 1;
            const afterThousand = tokens[i + consumed];
            const afterAfter = tokens[i + consumed + 1];
            if (
              afterThousand &&
              afterAfter &&
              WORD_UNITS[afterThousand.lower] !== undefined &&
              MULTIPLIERS[afterAfter.lower] === 100
            ) {
              current += WORD_UNITS[afterThousand.lower] * 100;
              endIdx = afterAfter.end;
              consumed += 2;
            }
          } else {
            current = current * mult;
            endIdx = lookahead.end;
            consumed += 1;
          }
          continue;
        }

        if (consumed > 1) {
          if (/^\d+$/.test(lookahead.raw)) {
            current += Number.parseInt(lookahead.raw, 10);
            endIdx = lookahead.end;
            consumed += 1;
          } else if (
            WORD_UNITS[lookahead.lower] !== undefined &&
            lookahead.lower !== 'no'
          ) {
            current += WORD_UNITS[lookahead.lower];
            endIdx = lookahead.end;
            consumed += 1;
          }
        }
        break;
      }

      results.push({
        value: current,
        raw: normalized.slice(tok.start, endIdx),
        startIndex: tok.start,
        endIndex: endIdx,
      });
      i += consumed;
      continue;
    }

    i += 1;
  }

  return results;
}
