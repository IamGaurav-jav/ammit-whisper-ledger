import {
  ParsedVoiceIntent,
  TransactionAction,
} from '../types/ledger';
import {
  ExtractedNumber,
  extractNumbers,
  normalizeDevanagariDigits,
} from './numberParser';

const UNDO_PATTERNS = [
  /\bundo\b/i,
  /\bdelete\s+last\b/i,
  /\bcancel\s+last\b/i,
  /\brevert\b/i,
  /\bgalti\b/i,
  /\bgalat\b/i,
  /ग़लत/u,
  /गलत/u,
  /हटाओ/u,
  /वापस\s+लो/u,
];

const BALANCE_PATTERNS = [
  /\bkitna\b/i,
  /\bbalance\b/i,
  /\bhisab\b/i,
  /\bhisaab\b/i,
  /\btotal\b/i,
  /\bowe\b/i,
  /\bowes\b/i,
  /कितना/u,
  /हिसाब/u,
  /कुल/u,
];

const UDHAAR_KEYWORDS = [
  'udhar',
  'udhaar',
  'udaar',
  'udar',
  'udaharan',
  'uther',
  'credit',
  'lent',
  'loan',
  'baaki',
  'baki',
  'bakaya',
  'khata',
  'khate',
  'likh',
  'likho',
  'owes',
  'owed',
  'due',
  'उधार',
  'उधर',
  'उदार',
  'उदाहरण',
  'बाकी',
  'बकाया',
  'खाता',
  'खाते',
  'लिख',
  'लिखो',
];

const JAMA_KEYWORDS = [
  'jama',
  'jam',
  'paid',
  'pay',
  'received',
  'got',
  'returned',
  'deposit',
  'mila',
  'mile',
  'mili',
  'wapas',
  'wapsi',
  'vaapas',
  'chukaya',
  'settled',
  'settle',
  'clear',
  'जमा',
  'जम',
  'मिला',
  'मिले',
  'मिली',
  'वापस',
  'वापसी',
  'चुकाया',
];

const CASH_SALE_KEYWORDS = [
  'ticket',
  'bhada',
  'bhaada',
  'fare',
  'sale',
  'bill',
  'cash',
  'nakad',
  'naqad',
  'saaman',
  'saman',
  'टिकट',
  'भाड़ा',
  'किराया',
  'नकद',
  'सामान',
  'बिल',
];

const NOTE_KEYWORDS = [
  'note',
  'not',
  'cash',
  'tender',
  'tendered',
  'patti',
  'नोट',
];

const STOP_WORDS = new Set([
  'ko', 'ne', 'ka', 'ki', 'ke', 'se', 'me', 'mein', 'pe', 'par',
  'diya', 'diye', 'di', 'liya', 'liye', 'li', 'kiya', 'kiye', 'hai', 'hain',
  'the', 'a', 'an', 'to', 'for', 'from', 'of', 'took', 'take', 'gave', 'give',
  'rupees', 'rupee', 'rupaye', 'rupaya', 'rs', 'inr', 'logged', 'log', 'add',
  'ko', 'को', 'ने', 'का', 'की', 'के', 'से', 'में', 'पर', 'दिया', 'दिए', 'दी',
  'लिया', 'लिए', 'ली', 'किया', 'किए', 'है', 'हैं', 'रुपये', 'रुपए', 'रुपया',
  'और', 'and', 'then', 'total', 'balance', 'hisab', 'hisaab', 'kitna',
  'कितना', 'हिसाब', 'कुल', 'change', 'chhutta', 'छुट्टा',
  'kya', 'क्या', 'kaun', 'कौन', 'kaise', 'कैसे', 'kab', 'कब', 'kahan', 'कहाँ',
  'haan', 'हाँ', 'nahi', 'नहीं', 'नही', 'theek', 'ठीक', 'achha', 'acha', 'अच्छा',
  'hello', 'ok', 'okay', 'bhai', 'भाई', 'sir', 'सर', 'ji', 'जी', 'something',
  'so', 'please', 'actually', 'matlab', 'मतलब', 'yaar', 'यार', 'arey', 'अरे',
  'um', 'uh', 'is', 'was', 'were', 'am', 'are', 'give', 'gave', 'got', 'get',
  ...UDHAAR_KEYWORDS,
  ...JAMA_KEYWORDS,
  ...CASH_SALE_KEYWORDS,
  ...NOTE_KEYWORDS,
]);

function containsAnyKeyword(tokensLower: string[], keywords: string[]): boolean {
  const set = new Set(tokensLower);
  return keywords.some((kw) => set.has(kw));
}

function detectAction(
  tokensLower: string[],
  rawLower: string,
  hasCashNote: boolean
): TransactionAction {
  const hasUdhaar = containsAnyKeyword(tokensLower, UDHAAR_KEYWORDS);
  const hasJama = containsAnyKeyword(tokensLower, JAMA_KEYWORDS);
  const hasCashSale = containsAnyKeyword(tokensLower, CASH_SALE_KEYWORDS);

  if (hasUdhaar) {
    return 'udhaar';
  }
  if (hasJama) {
    return 'jama';
  }
  if (hasCashSale) {
    return 'cash_sale';
  }

  // Hindi grammar heuristic (Unicode-safe boundaries so Devanagari ने/को/से/दिया/लिया match cleanly):
  // "Ramesh ने 50 दिया" / "Ramesh से 50 लिया" / "from Ramesh" -> jama
  // "Ramesh को 50 दिया" -> udhaar
  const hasNe = /(?:^|[^\p{L}\p{M}])(?:ne|ने)(?=$|[^\p{L}\p{M}])/u.test(rawLower);
  const hasSe = /(?:^|[^\p{L}\p{M}])(?:se|से|from)(?=$|[^\p{L}\p{M}])/u.test(rawLower);
  const hasKo = /(?:^|[^\p{L}\p{M}])(?:ko|को)(?=$|[^\p{L}\p{M}])/u.test(rawLower);
  const hasDiya = /(?:^|[^\p{L}\p{M}])(?:diya|दिया|diye|दिए)(?=$|[^\p{L}\p{M}])/u.test(rawLower);
  const hasLiya = /(?:^|[^\p{L}\p{M}])(?:liya|लिया|liye|लिए)(?=$|[^\p{L}\p{M}])/u.test(rawLower);

  if (hasNe && hasDiya) {
    return 'jama';
  }
  if (hasSe && (hasLiya || hasDiya || !hasKo)) {
    return 'jama';
  }
  if (hasKo && hasDiya) {
    return 'udhaar';
  }

  if (hasCashNote) {
    return 'cash_sale';
  }

  // Default for a quick vendor voice entry like "Ramesh 50" is udhaar.
  return 'udhaar';
}

function splitNumbersIntoAmountAndTender(
  text: string,
  numbers: ExtractedNumber[]
): { amount: number | null; cashTendered: number | null; explicitCashTaken: boolean } {
  if (numbers.length === 0) {
    return { amount: null, cashTendered: null, explicitCashTaken: false };
  }

  if (numbers.length === 1) {
    return { amount: numbers[0].value, cashTendered: null, explicitCashTaken: false };
  }

  // Identify which number is associated with a note / cash tender / "liya" (received)
  let tenderIdx = -1;
  for (let idx = 0; idx < numbers.length; idx++) {
    const num = numbers[idx];
    const windowAfter = text.slice(num.endIndex, num.endIndex + 28).toLowerCase();
    const windowBefore = text.slice(Math.max(0, num.startIndex - 22), num.startIndex).toLowerCase();

    const afterIsNote = /(?:ka|का|को|के|की|of)?\s*(?:note|नोट|cash|liya|लिया|mila|मिला)/u.test(windowAfter);
    const beforeIsNote = /(?:took|taken|received|note|नोट|cash|liya|लिया)\s*$/u.test(windowBefore);

    if (afterIsNote || beforeIsNote) {
      tenderIdx = idx;
    }
  }

  if (tenderIdx !== -1) {
    const cashTendered = numbers[tenderIdx].value;
    const other = numbers.find((_, i) => i !== tenderIdx);
    return {
      amount: other ? other.value : null,
      cashTendered,
      explicitCashTaken: true,
    };
  }

  // Fallback when 2 numbers appear (e.g., "30 100"): second value is cash received/tendered
  return {
    amount: numbers[0].value,
    cashTendered: numbers[1].value,
    explicitCashTaken: false,
  };
}

export function extractCustomerName(
  text: string,
  numbers: ExtractedNumber[]
): string | null {
  // Blank out numeric spans so number words aren't mistaken for names
  let masked = normalizeDevanagariDigits(text);
  for (let idx = numbers.length - 1; idx >= 0; idx--) {
    const n = numbers[idx];
    masked = `${masked.slice(0, n.startIndex)} ${masked.slice(n.endIndex)}`;
  }

  // Pattern 1: explicit postposition "<Name> ko/ne/ka/se/को/ने/का/से" (Unicode-safe boundary)
  const postpositionMatch = masked.match(
    /([\p{L}\p{M}]{2,}(?:\s+[\p{L}\p{M}]{2,})?)\s+(?:ko|ne|ka|ki|ke|se|को|ने|का|की|के|से)(?=$|[^\p{L}\p{M}])/iu
  );
  if (postpositionMatch) {
    const candidateTokens = postpositionMatch[1]
      .trim()
      .split(/\s+/)
      .filter((t) => !STOP_WORDS.has(t.toLowerCase()));
    if (candidateTokens.length > 0) {
      return formatName(candidateTokens.join(' '));
    }
  }

  // Pattern 2: first meaningful non-keyword word(s)
  const rawTokens = masked.match(/[\p{L}\p{M}]{2,}/gu) ?? [];
  const nameTokens: string[] = [];
  for (const tok of rawTokens) {
    const lower = tok.toLowerCase();
    if (STOP_WORDS.has(lower)) {
      if (nameTokens.length > 0) break;
      continue;
    }
    nameTokens.push(tok);
    if (nameTokens.length >= 2) break;
  }

  if (nameTokens.length === 0) {
    return null;
  }

  return formatName(nameTokens.join(' '));
}

function formatName(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((part) => {
      if (/^[a-zA-Z]/.test(part)) {
        return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
      }
      return part;
    })
    .join(' ');
}

export function parseVoiceUtterance(rawText: string): ParsedVoiceIntent {
  const text = normalizeDevanagariDigits(rawText.trim());
  if (!text) {
    return { kind: 'unknown' };
  }

  if (UNDO_PATTERNS.some((re) => re.test(text))) {
    return { kind: 'undo' };
  }

  const numbers = extractNumbers(text);
  const tokensLower = (text.match(/[\p{L}\p{M}\d]+/gu) ?? []).map((t) => t.toLowerCase());

  if (numbers.length === 0 && BALANCE_PATTERNS.some((re) => re.test(text))) {
    const customer = extractCustomerName(text, numbers);
    return {
      kind: 'balance',
      customer,
    };
  }

  const hasExplicitUdhaar = containsAnyKeyword(tokensLower, UDHAAR_KEYWORDS);
  const hasCashNote = containsAnyKeyword(tokensLower, NOTE_KEYWORDS);
  let action = detectAction(tokensLower, text.toLowerCase(), hasCashNote);
  const { amount: rawAmount, cashTendered, explicitCashTaken } =
    splitNumbersIntoAmountAndTender(text, numbers);
  const customer = extractCustomerName(text, numbers);

  if (rawAmount === null && customer === null) {
    return { kind: 'unknown' };
  }

  let amount = rawAmount;
  let grossAmount: number | null = rawAmount;
  let change = 0;

  if (cashTendered !== null && rawAmount !== null) {
    if (cashTendered < rawAmount) {
      // Partial payment: e.g. "Ramesh ko 100 diya 50 liya" -> 100 - 50 = ₹50 udhaar due
      action = 'udhaar';
      grossAmount = rawAmount;
      amount = Math.round((rawAmount - cashTendered) * 100) / 100;
      change = 0;
    } else {
      // Cash tendered covers or exceeds bill/amount -> calculate change to return
      if (!hasExplicitUdhaar && explicitCashTaken && action === 'udhaar') {
        // e.g. "50 diya 100 liya" without udhaar keyword -> cash sale with ₹50 change
        action = 'cash_sale';
      }
      change = Math.round((cashTendered - rawAmount) * 100) / 100;
    }
  }

  const resolvedCustomer =
    customer ?? (action === 'cash_sale' ? 'Walk-in / Ticket' : null);

  return {
    kind: 'transaction',
    customer: resolvedCustomer,
    action,
    amount,
    grossAmount,
    cashTendered,
    change,
    ambiguousAmount: false,
  };
}
