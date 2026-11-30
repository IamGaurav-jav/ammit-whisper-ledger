import { describe, expect, it } from 'vitest';
import { extractNumbers } from './numberParser';
import { parseVoiceUtterance } from './ledgerParser';
import { processVoiceUtterance, summarizeCustomers } from '../voice/conversationFlow';
import { LedgerEntry } from '../types/ledger';

describe('numberParser', () => {
  it('parses Devanagari and Hinglish compound numbers', () => {
    expect(extractNumbers('पचास').map((n) => n.value)).toEqual([50]);
    expect(extractNumbers('सौ').map((n) => n.value)).toEqual([100]);
    expect(extractNumbers('दो सौ पचास').map((n) => n.value)).toEqual([250]);
    expect(extractNumbers('dedh sau').map((n) => n.value)).toEqual([150]);
    expect(extractNumbers('५० और १००').map((n) => n.value)).toEqual([50, 100]);
  });
});

describe('ledgerParser', () => {
  it('parses exact Round 1 Hinglish/Devanagari credit + note example', () => {
    const parsed = parseVoiceUtterance('Ramesh को पचास उधार दिया। सौ का note लिया।');
    expect(parsed).toEqual({
      kind: 'transaction',
      customer: 'Ramesh',
      action: 'udhaar',
      amount: 50,
      grossAmount: 50,
      cashTendered: 100,
      change: 50,
      ambiguousAmount: false,
    });
  });

  it('parses Latin Hinglish credit + note', () => {
    const parsed = parseVoiceUtterance('Ramesh ko 50 udhar diya 100 ka note liya');
    expect(parsed).toMatchObject({
      kind: 'transaction',
      customer: 'Ramesh',
      action: 'udhaar',
      amount: 50,
      grossAmount: 50,
      cashTendered: 100,
      change: 50,
    });
  });

  it('parses simple English credit entry', () => {
    const parsed = parseVoiceUtterance('Ramesh, ₹50 credit');
    expect(parsed).toMatchObject({
      kind: 'transaction',
      customer: 'Ramesh',
      action: 'udhaar',
      amount: 50,
      cashTendered: null,
      change: 0,
    });
  });

  it('parses jama (repayment) in Hindi/Hinglish', () => {
    const parsed = parseVoiceUtterance('Suresh ने दो सौ जमा किया');
    expect(parsed).toMatchObject({
      kind: 'transaction',
      customer: 'Suresh',
      action: 'jama',
      amount: 200,
      change: 0,
    });
  });

  it('distinguishes Devanagari ने vs को grammar for repayment vs udhaar', () => {
    expect(parseVoiceUtterance('रमेश ने 50 दिया')).toMatchObject({
      kind: 'transaction',
      customer: 'रमेश',
      action: 'jama',
      amount: 50,
    });
    expect(parseVoiceUtterance('रमेश को 50 दिया')).toMatchObject({
      kind: 'transaction',
      customer: 'रमेश',
      action: 'udhaar',
      amount: 50,
    });
    expect(parseVoiceUtterance('रमेश को 50 उधार दिया 100 का नोट लिया')).toMatchObject({
      kind: 'transaction',
      customer: 'रमेश',
      action: 'udhaar',
      amount: 50,
      grossAmount: 50,
      cashTendered: 100,
      change: 50,
    });
  });

  it('parses bus conductor ticket cash sale with change calculation', () => {
    const parsed = parseVoiceUtterance('30 ka ticket 100 ka note');
    expect(parsed).toMatchObject({
      kind: 'transaction',
      customer: 'Walk-in / Ticket',
      action: 'cash_sale',
      amount: 30,
      cashTendered: 100,
      change: 70,
    });
  });

  it('computes partial payment udhaar math when given > taken (100 diya 50 liya -> 50 udhaar)', () => {
    const parsed = parseVoiceUtterance('ramesh ko 100 diya 50 liya something');
    expect(parsed).toMatchObject({
      kind: 'transaction',
      customer: 'Ramesh',
      action: 'udhaar',
      grossAmount: 100,
      cashTendered: 50,
      amount: 50,
      change: 0,
    });

    const sixtyPaid = parseVoiceUtterance('ramesh ko 100 diya 60 liya');
    expect(sixtyPaid).toMatchObject({
      kind: 'transaction',
      customer: 'Ramesh',
      action: 'udhaar',
      grossAmount: 100,
      cashTendered: 60,
      amount: 40,
      change: 0,
    });
  });

  it('handles Safari Hindi homophones (उदाहरण, को नोट) and ignores filler words like क्या', () => {
    expect(parseVoiceUtterance('रमेश को 50 उदाहरण दिया और 100 को नोट लिया')).toMatchObject({
      kind: 'transaction',
      customer: 'रमेश',
      action: 'udhaar',
      amount: 50,
      grossAmount: 50,
      cashTendered: 100,
      change: 50,
    });

    expect(parseVoiceUtterance('क्या')).toEqual({ kind: 'unknown' });

    expect(parseVoiceUtterance('So Ramesh owes 50')).toMatchObject({
      kind: 'transaction',
      customer: 'Ramesh',
      action: 'udhaar',
      amount: 50,
      cashTendered: null,
      change: 0,
    });

    expect(parseVoiceUtterance('Ramesh से 50 लिया')).toMatchObject({
      kind: 'transaction',
      customer: 'Ramesh',
      action: 'jama',
      amount: 50,
    });
  });

  it('parses undo and balance voice commands', () => {
    expect(parseVoiceUtterance('ग़लत undo')).toEqual({ kind: 'undo' });
    expect(parseVoiceUtterance('Ramesh का हिसाब')).toEqual({
      kind: 'balance',
      customer: 'Ramesh',
    });
  });
});

describe('conversationFlow', () => {
  it('triggers <85% confidence clarification and logs on restatement', () => {
    const firstTurn = processVoiceUtterance({
      transcript: 'Ramesh ko 25 udhar diya 100 ka note liya',
      sttConfidence: 0.72,
      confidenceThreshold: 0.85,
      language: 'hi-IN',
      pendingClarification: null,
      entries: [],
      nowIso: '2026-11-30T06:00:00.000Z',
    });

    expect(firstTurn.type).toBe('clarify');
    if (firstTurn.type !== 'clarify') throw new Error('expected clarify');
    expect(firstTurn.whisperText).toBe('Repeat amount for Ramesh.');

    const secondTurn = processVoiceUtterance({
      transcript: 'पचास',
      sttConfidence: 0.94,
      confidenceThreshold: 0.85,
      language: 'hi-IN',
      pendingClarification: firstTurn.pendingClarification,
      entries: [],
      nowIso: '2026-11-30T06:00:05.000Z',
    });

    expect(secondTurn.type).toBe('logged');
    if (secondTurn.type !== 'logged') throw new Error('expected logged');
    expect(secondTurn.entry.customer).toBe('Ramesh');
    expect(secondTurn.entry.amount).toBe(50);
    expect(secondTurn.entry.cashTendered).toBe(100);
    expect(secondTurn.entry.change).toBe(50);
    expect(secondTurn.whisperText).toBe('ठीक है, 50 logged. Change 50.');
  });

  it('computes net customer udhaar across udhaar and jama', () => {
    const entries: LedgerEntry[] = [
      {
        id: '1',
        createdAt: '2026-11-30T06:00:00.000Z',
        customer: 'Ramesh',
        action: 'udhaar',
        amount: 150,
        cashTendered: null,
        change: 0,
        rawTranscript: 'Ramesh 150 udhaar',
        confidence: 0.95,
        language: 'en-IN',
      },
      {
        id: '2',
        createdAt: '2026-11-30T06:10:00.000Z',
        customer: 'Ramesh',
        action: 'jama',
        amount: 50,
        cashTendered: null,
        change: 0,
        rawTranscript: 'Ramesh 50 jama',
        confidence: 0.96,
        language: 'en-IN',
      },
    ];

    const summary = summarizeCustomers(entries);
    expect(summary).toHaveLength(1);
    expect(summary[0].netUdhaar).toBe(100);

    const balanceResp = processVoiceUtterance({
      transcript: 'Ramesh kitna',
      sttConfidence: 0.95,
      confidenceThreshold: 0.85,
      language: 'en-IN',
      pendingClarification: null,
      entries,
    });
    expect(balanceResp.type).toBe('balance');
    expect(balanceResp.whisperText).toBe('Ramesh owes 100.');

    // Also breaks out of pending clarification if user asks a balance question
    const escapeBalance = processVoiceUtterance({
      transcript: 'Ramesh को कितना दिया',
      sttConfidence: 0.9,
      confidenceThreshold: 0.85,
      language: 'hi-IN',
      pendingClarification: {
        field: 'amount',
        draft: {
          kind: 'transaction',
          customer: 'Suresh',
          action: 'udhaar',
          amount: null,
          cashTendered: null,
          change: 0,
          ambiguousAmount: false,
        },
        originalTranscript: 'Suresh',
        promptText: 'Repeat amount for Suresh.',
      },
      entries,
    });
    expect(escapeBalance.type).toBe('balance');
    expect(escapeBalance.whisperText).toBe('Ramesh owes 100.');
  });
});
