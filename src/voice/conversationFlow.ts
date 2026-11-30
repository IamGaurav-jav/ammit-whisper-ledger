import {
  CustomerSummary,
  LedgerEntry,
  ParsedTransactionIntent,
  PendingClarification,
  VoiceLanguage,
} from '../types/ledger';
import { extractNumbers } from '../parser/numberParser';
import { extractCustomerName, parseVoiceUtterance } from '../parser/ledgerParser';

export interface ProcessUtteranceInput {
  transcript: string;
  sttConfidence: number; // 0..1 (browser STT can return 0 when omitted)
  confidenceThreshold: number; // default 0.85
  language: VoiceLanguage;
  pendingClarification: PendingClarification | null;
  entries: LedgerEntry[];
  nowIso?: string;
}

export type ProcessUtteranceOutcome =
  | {
      type: 'logged';
      entry: LedgerEntry;
      whisperText: string;
      pendingClarification: null;
    }
  | {
      type: 'clarify';
      pendingClarification: PendingClarification;
      whisperText: string;
    }
  | {
      type: 'undone';
      removedEntry: LedgerEntry;
      whisperText: string;
      pendingClarification: null;
    }
  | {
      type: 'balance';
      whisperText: string;
      pendingClarification: null;
    }
  | {
      type: 'cancelled';
      whisperText: string;
      pendingClarification: null;
    }
  | {
      type: 'ignored';
      whisperText: string;
      reason?: string;
      pendingClarification: PendingClarification | null;
    };

const CANCEL_WORDS = /\b(?:cancel|stop|chhodo|chodo|rehne\s*do|nevermind)\b|छोड़ो|रहने\s*दो/iu;

export function summarizeCustomers(entries: LedgerEntry[]): CustomerSummary[] {
  const map = new Map<string, CustomerSummary>();

  for (const entry of entries) {
    if (entry.action === 'cash_sale') continue;
    const key = entry.customer.toLowerCase();
    const existing = map.get(key);
    const delta = entry.action === 'udhaar' ? entry.amount : -entry.amount;

    if (!existing) {
      map.set(key, {
        customer: entry.customer,
        netUdhaar: delta,
        txCount: 1,
        lastUpdated: entry.createdAt,
      });
    } else {
      existing.netUdhaar += delta;
      existing.txCount += 1;
      if (entry.createdAt > existing.lastUpdated) {
        existing.lastUpdated = entry.createdAt;
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => b.netUdhaar - a.netUdhaar);
}

function buildConfirmationWhisper(entry: LedgerEntry): string {
  const changePrefix = entry.change > 0 ? `Change ${entry.change}. ` : '';

  if (
    entry.action === 'udhaar' &&
    entry.grossAmount &&
    entry.cashTendered !== null &&
    entry.cashTendered < entry.grossAmount
  ) {
    return `${entry.grossAmount} minus ${entry.cashTendered} received. ${entry.customer} owes ${entry.amount}.`;
  }

  if (entry.action === 'udhaar') {
    if (entry.change > 0) {
      return `${changePrefix}${entry.customer} udhar ${entry.amount} logged.`;
    }
    return `Logged: ${entry.customer} owes ${entry.amount}.`;
  }

  if (entry.action === 'jama') {
    return `${changePrefix}Logged: ${entry.customer} paid ${entry.amount}.`;
  }

  return `${changePrefix}Sale ${entry.amount} logged.`;
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function finalizeDraft(
  draft: ParsedTransactionIntent,
  rawTranscript: string,
  confidence: number,
  language: VoiceLanguage,
  nowIso: string
): LedgerEntry {
  const amount = draft.amount ?? 0;
  const grossAmount = draft.grossAmount ?? amount;
  const cashTendered = draft.cashTendered;
  const isPartialPayment =
    draft.action === 'udhaar' &&
    cashTendered !== null &&
    grossAmount > amount &&
    cashTendered < grossAmount;
  const change =
    !isPartialPayment && cashTendered !== null && cashTendered >= amount
      ? Math.round((cashTendered - amount) * 100) / 100
      : 0;

  return {
    id: createId(),
    createdAt: nowIso,
    customer: draft.customer ?? 'Walk-in',
    action: draft.action,
    amount,
    grossAmount,
    cashTendered,
    change,
    rawTranscript,
    confidence,
    language,
  };
}

export function processVoiceUtterance(
  input: ProcessUtteranceInput
): ProcessUtteranceOutcome {
  const transcript = input.transcript.trim();
  const nowIso = input.nowIso ?? new Date().toISOString();
  // Some browser speech engines omit confidence (0). Treat 0 as 0.90 unless explicitly noisy.
  const effectiveConfidence = input.sttConfidence > 0 ? input.sttConfidence : 0.9;

  if (!transcript) {
    return {
      type: 'ignored',
      whisperText: '',
      pendingClarification: input.pendingClarification,
    };
  }

  if (input.pendingClarification) {
    if (CANCEL_WORDS.test(transcript)) {
      return {
        type: 'cancelled',
        whisperText: 'Cancelled.',
        pendingClarification: null,
      };
    }

    // Break out of clarification automatically if user asks a balance query, undo, or gives a brand new full transaction
    const escapeIntent = parseVoiceUtterance(transcript);
    const shouldEscapeClarify =
      escapeIntent.kind === 'undo' ||
      escapeIntent.kind === 'balance' ||
      (escapeIntent.kind === 'transaction' &&
        escapeIntent.customer !== null &&
        escapeIntent.amount !== null);

    if (!shouldEscapeClarify) {
      const pending = input.pendingClarification;
      if (pending.field === 'amount') {
        const nums = extractNumbers(transcript);
        if (nums.length > 0 && nums[0].value > 0) {
          const confirmedAmount = nums[0].value;
          const updatedDraft: ParsedTransactionIntent = {
            ...pending.draft,
            amount: confirmedAmount,
            grossAmount: confirmedAmount,
          };
          const entry = finalizeDraft(
            updatedDraft,
            `${pending.originalTranscript} -> ${transcript}`,
            effectiveConfidence,
            input.language,
            nowIso
          );
          const changeNote = entry.change > 0 ? ` Change ${entry.change}.` : '';
          return {
            type: 'logged',
            entry,
            whisperText: `ठीक है, ${entry.amount} logged.${changeNote}`,
            pendingClarification: null,
          };
        }

        return {
          type: 'clarify',
          pendingClarification: pending,
          whisperText: pending.promptText,
        };
      }

      if (pending.field === 'customer') {
        const candidate =
          extractCustomerName(transcript, []) ?? transcript.split(/\s+/)[0];
        if (candidate) {
          const updatedDraft: ParsedTransactionIntent = {
            ...pending.draft,
            customer: candidate,
          };
          const entry = finalizeDraft(
            updatedDraft,
            `${pending.originalTranscript} -> ${transcript}`,
            effectiveConfidence,
            input.language,
            nowIso
          );
          return {
            type: 'logged',
            entry,
            whisperText: buildConfirmationWhisper(entry),
            pendingClarification: null,
          };
        }
      }
    }
  }

  const intent = parseVoiceUtterance(transcript);

  if (intent.kind === 'undo') {
    if (input.entries.length === 0) {
      return {
        type: 'ignored',
        whisperText: 'Nothing to undo.',
        pendingClarification: null,
      };
    }
    return {
      type: 'undone',
      removedEntry: input.entries[0],
      whisperText: `Undone ${input.entries[0].customer} ${input.entries[0].amount}.`,
      pendingClarification: null,
    };
  }

  if (intent.kind === 'balance') {
    const summaries = summarizeCustomers(input.entries);
    if (intent.customer) {
      const found = summaries.find(
        (s) => s.customer.toLowerCase() === intent.customer?.toLowerCase()
      );
      if (!found || found.netUdhaar === 0) {
        return {
          type: 'balance',
          whisperText: `${intent.customer} balance is zero.`,
          pendingClarification: null,
        };
      }
      if (found.netUdhaar > 0) {
        return {
          type: 'balance',
          whisperText: `${found.customer} owes ${found.netUdhaar}.`,
          pendingClarification: null,
        };
      }
      return {
        type: 'balance',
        whisperText: `${found.customer} has ${Math.abs(found.netUdhaar)} advance.`,
        pendingClarification: null,
      };
    }

    const totalUdhaar = summaries.reduce(
      (acc, item) => acc + Math.max(0, item.netUdhaar),
      0
    );
    return {
      type: 'balance',
      whisperText: `Total udhar pending ${totalUdhaar}.`,
      pendingClarification: null,
    };
  }

  if (intent.kind === 'unknown') {
    // Silently ignore ambient room chatter without blocking the mic, but report reason to UI
    return {
      type: 'ignored',
      whisperText: '',
      reason: 'No amount or ledger command detected — say e.g. "Ramesh 50 udhaar".',
      pendingClarification: null,
    };
  }

  // Missing amount -> clarify
  if (intent.amount === null || intent.amount <= 0) {
    const target = intent.customer ? ` for ${intent.customer}` : '';
    const promptText = `Repeat amount${target}.`;
    return {
      type: 'clarify',
      pendingClarification: {
        field: 'amount',
        draft: intent,
        originalTranscript: transcript,
        promptText,
      },
      whisperText: promptText,
    };
  }

  // Low confidence (< 85% default) -> clarify amount per Round 1 spec
  if (effectiveConfidence < input.confidenceThreshold) {
    const target = intent.customer ? ` for ${intent.customer}` : '';
    const promptText = `Repeat amount${target}.`;
    return {
      type: 'clarify',
      pendingClarification: {
        field: 'amount',
        draft: intent,
        originalTranscript: transcript,
        promptText,
      },
      whisperText: promptText,
    };
  }

  // Missing customer for credit/payment -> clarify customer
  if (!intent.customer) {
    const promptText = `Customer name for ${intent.amount}?`;
    return {
      type: 'clarify',
      pendingClarification: {
        field: 'customer',
        draft: intent,
        originalTranscript: transcript,
        promptText,
      },
      whisperText: promptText,
    };
  }

  const entry = finalizeDraft(
    intent,
    transcript,
    effectiveConfidence,
    input.language,
    nowIso
  );

  return {
    type: 'logged',
    entry,
    whisperText: buildConfirmationWhisper(entry),
    pendingClarification: null,
  };
}
