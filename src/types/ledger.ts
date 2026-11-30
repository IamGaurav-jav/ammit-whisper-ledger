export type TransactionAction = 'udhaar' | 'jama' | 'cash_sale';

export type VoiceLanguage = 'en-IN' | 'hi-IN';

export interface LedgerEntry {
  id: string;
  createdAt: string;
  customer: string;
  action: TransactionAction;
  amount: number;
  grossAmount?: number | null;
  cashTendered: number | null;
  change: number;
  rawTranscript: string;
  confidence: number;
  language: VoiceLanguage;
}

export interface CustomerSummary {
  customer: string;
  netUdhaar: number;
  txCount: number;
  lastUpdated: string;
}

export interface ParsedTransactionIntent {
  kind: 'transaction';
  customer: string | null;
  action: TransactionAction;
  amount: number | null;
  grossAmount?: number | null;
  cashTendered: number | null;
  change: number;
  ambiguousAmount: boolean;
}

export interface ParsedUndoIntent {
  kind: 'undo';
}

export interface ParsedBalanceIntent {
  kind: 'balance';
  customer: string | null;
}

export interface ParsedUnknownIntent {
  kind: 'unknown';
}

export type ParsedVoiceIntent =
  | ParsedTransactionIntent
  | ParsedUndoIntent
  | ParsedBalanceIntent
  | ParsedUnknownIntent;

export interface PendingClarification {
  field: 'amount' | 'customer';
  draft: ParsedTransactionIntent;
  originalTranscript: string;
  promptText: string;
}
