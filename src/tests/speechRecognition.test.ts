import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  accumulateTranscript,
  shouldUseContinuousMode,
  isSafariBrowser,
  classifySpeechError,
  ensureMicrophoneReady,
  SpeechRecognitionResultListLike,
} from '../lib/speechRecognition';

function makeResults(
  entries: Array<{ transcript: string; isFinal: boolean }>
): SpeechRecognitionResultListLike {
  const list: Record<number, { isFinal: boolean; length: number; 0: { transcript: string; confidence: number } }> & {
    length: number;
  } = {
    length: entries.length,
  };
  entries.forEach((entry, idx) => {
    list[idx] = {
      isFinal: entry.isFinal,
      length: 1,
      0: { transcript: entry.transcript, confidence: 0.9 },
    };
  });
  return list as unknown as SpeechRecognitionResultListLike;
}

describe('speechRecognition helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('accumulateTranscript', () => {
    it('preserves earlier finalized segments when resultIndex advances', () => {
      const step1 = accumulateTranscript(
        makeResults([{ transcript: 'spent 200', isFinal: true }]),
        0,
        ''
      );
      expect(step1.finalTranscript).toBe('spent 200');
      expect(step1.combined).toBe('spent 200');

      const step2 = accumulateTranscript(
        makeResults([
          { transcript: 'spent 200', isFinal: true },
          { transcript: 'on chai', isFinal: false },
        ]),
        1,
        step1.finalTranscript
      );
      expect(step2.finalTranscript).toBe('spent 200');
      expect(step2.interimTranscript).toBe('on chai');
      expect(step2.combined).toBe('spent 200 on chai');

      const step3 = accumulateTranscript(
        makeResults([
          { transcript: 'spent 200', isFinal: true },
          { transcript: 'on chai at tapri', isFinal: true },
        ]),
        1,
        step2.finalTranscript
      );
      expect(step3.finalTranscript).toBe('spent 200 on chai at tapri');
      expect(step3.combined).toBe('spent 200 on chai at tapri');
    });

    it('deduplicates repeated trailing final chunks emitted on mobile Chromium', () => {
      const res = accumulateTranscript(
        makeResults([
          { transcript: 'auto 60', isFinal: true },
          { transcript: 'auto 60', isFinal: true },
        ]),
        0,
        ''
      );
      expect(res.finalTranscript).toBe('auto 60');
    });
  });

  describe('browser capability helpers', () => {
    it('disables continuous mode on Android', () => {
      expect(
        shouldUseContinuousMode(
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36'
        )
      ).toBe(false);
      expect(
        shouldUseContinuousMode(
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36'
        )
      ).toBe(true);
    });

    it('detects Safari accurately without matching Chrome or Edge', () => {
      expect(
        isSafariBrowser(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
        )
      ).toBe(true);
      expect(
        isSafariBrowser(
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36'
        )
      ).toBe(false);
    });
  });

  describe('classifySpeechError', () => {
    it('ignores aborted errors from intentional stop', () => {
      const res = classifySpeechError('aborted');
      expect(res.shouldIgnore).toBe(true);
    });

    it('stays in idle with tap prompt when auto-start receives not-allowed', () => {
      const res = classifySpeechError('not-allowed', { fromAutoStart: true });
      expect(res.nextPhase).toBe('idle');
      expect(res.message).toContain('Tap the microphone button');
    });

    it('falls back to manual_fallback when explicit user tap receives not-allowed', () => {
      const res = classifySpeechError('not-allowed', { fromAutoStart: false });
      expect(res.nextPhase).toBe('manual_fallback');
    });

    it('distinguishes missing microphone vs busy microphone on audio-capture', () => {
      const noMic = classifySpeechError('audio-capture', { hasAudioInput: false });
      expect(noMic.nextPhase).toBe('manual_fallback');
      expect(noMic.message).toContain('No microphone was detected');

      const busyMic = classifySpeechError('audio-capture', { hasAudioInput: true });
      expect(busyMic.nextPhase).toBe('manual_fallback');
      expect(busyMic.message).toContain('no other app is locking it');
    });

    it('triggers en-US fallback on language-not-supported when en-IN fails', () => {
      const res = classifySpeechError('language-not-supported', {
        currentLang: 'en-IN',
        langFallbackAttempted: false,
      });
      expect(res.retryLang).toBe('en-US');
    });
  });

  describe('ensureMicrophoneReady', () => {
    it('blocks insecure non-HTTPS origins', async () => {
      vi.stubGlobal('window', { isSecureContext: false });
      const res = await ensureMicrophoneReady({ fromAutoStart: false, isSafari: false });
      expect(res.ok).toBe(false);
      expect(res.errorPhase).toBe('manual_fallback');
      expect(res.errorMessage).toContain('HTTPS');
    });

    it('requests getUserMedia when permission is prompt and immediately stops tracks', async () => {
      const stopSpy = vi.fn();
      const mockStream = {
        getAudioTracks: () => [{ readyState: 'live', stop: stopSpy }],
        getTracks: () => [{ readyState: 'live', stop: stopSpy }],
      };

      vi.stubGlobal('window', { isSecureContext: true });
      vi.stubGlobal('navigator', {
        permissions: {
          query: vi.fn().mockResolvedValue({ state: 'prompt' }),
        },
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(mockStream),
        },
      });

      const res = await ensureMicrophoneReady({ fromAutoStart: false, isSafari: false });
      expect(res.ok).toBe(true);
      expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it('returns friendly idle message on auto-start NotAllowedError', async () => {
      const err = new Error('Permission denied');
      err.name = 'NotAllowedError';

      vi.stubGlobal('window', { isSecureContext: true });
      vi.stubGlobal('navigator', {
        permissions: {
          query: vi.fn().mockResolvedValue({ state: 'prompt' }),
        },
        mediaDevices: {
          getUserMedia: vi.fn().mockRejectedValue(err),
        },
      });

      const res = await ensureMicrophoneReady({ fromAutoStart: true, isSafari: false });
      expect(res.ok).toBe(false);
      expect(res.errorPhase).toBe('idle');
    });
  });
});
