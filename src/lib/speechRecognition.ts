export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorLike {
  error: string;
  message?: string;
}

export type VoiceLang = 'en-IN' | 'en-US' | 'hi-IN';

export interface TranscriptAccumulation {
  finalTranscript: string;
  interimTranscript: string;
  combined: string;
}

/**
 * Accumulates finalized and interim speech results across onresult callbacks
 * without discarding earlier finalized segments when resultIndex advances.
 */
export function accumulateTranscript(
  results: SpeechRecognitionResultListLike,
  resultIndex: number,
  previousFinal: string
): TranscriptAccumulation {
  let finalTranscript = previousFinal.trim();
  let interimTranscript = '';

  const startIdx = Math.max(0, resultIndex || 0);
  for (let i = startIdx; i < results.length; i++) {
    const item = results[i];
    const chunk = item?.[0]?.transcript?.trim() ?? '';
    if (!chunk) continue;

    if (item.isFinal) {
      // Guard against mobile Chromium occasionally emitting duplicate trailing final chunks
      if (!finalTranscript || !finalTranscript.toLowerCase().endsWith(chunk.toLowerCase())) {
        finalTranscript = finalTranscript ? `${finalTranscript} ${chunk}` : chunk;
      }
    } else {
      interimTranscript = interimTranscript ? `${interimTranscript} ${chunk}` : chunk;
    }
  }

  const combined = [finalTranscript, interimTranscript]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    finalTranscript,
    interimTranscript,
    combined,
  };
}

/**
 * Android Chromium has a well-known Web Speech API bug where continuous=true
 * frequently drops audio or duplicates segments. Disable continuous on Android.
 */
export function shouldUseContinuousMode(userAgent: string): boolean {
  return !/Android/i.test(userAgent);
}

/**
 * Safari (desktop and iOS) requires SpeechRecognition.start() synchronously
 * inside a user gesture without an intervening async await.
 */
export function isSafariBrowser(userAgent: string): boolean {
  return /^((?!chrome|crios|android|edg|opr).)*safari/i.test(userAgent);
}

export interface ErrorClassification {
  nextPhase: 'idle' | 'manual_fallback';
  message: string | null;
  retryLang?: VoiceLang;
  shouldIgnore?: boolean;
}

/**
 * Classifies Web Speech API errors into actionable next states and messages.
 */
export function classifySpeechError(
  errorCode: string,
  options: {
    fromAutoStart?: boolean;
    audioStarted?: boolean;
    hasAudioInput?: boolean | null;
    langFallbackAttempted?: boolean;
    currentLang?: string;
  } = {}
): ErrorClassification {
  const {
    fromAutoStart = false,
    audioStarted = false,
    hasAudioInput = null,
    langFallbackAttempted = false,
    currentLang = 'en-IN',
  } = options;

  if (errorCode === 'aborted') {
    return { nextPhase: 'idle', message: null, shouldIgnore: true };
  }

  if (errorCode === 'language-not-supported' && !langFallbackAttempted && currentLang !== 'en-US') {
    return {
      nextPhase: 'idle',
      message: null,
      retryLang: 'en-US',
    };
  }

  if (errorCode === 'not-allowed' || errorCode === 'service-not-allowed') {
    if (fromAutoStart) {
      return {
        nextPhase: 'idle',
        message: 'Tap the microphone button to allow mic access and start speaking.',
      };
    }
    return {
      nextPhase: 'manual_fallback',
      message:
        'Microphone access was blocked. Allow Microphone permission in your browser address bar, then tap Try Mic — or type below:',
    };
  }

  if (errorCode === 'audio-capture') {
    if (hasAudioInput === false) {
      return {
        nextPhase: 'manual_fallback',
        message:
          'No microphone was detected on this device. Connect or enable a microphone, or type below:',
      };
    }
    return {
      nextPhase: 'manual_fallback',
      message:
        'Could not capture audio from your microphone. Make sure no other app is locking it and it is not muted in system settings, or type below:',
    };
  }

  if (errorCode === 'no-speech') {
    return {
      nextPhase: 'idle',
      message: audioStarted
        ? "Didn't hear any speech. Check that your mic isn't muted, then tap the mic to try again."
        : 'No audio reached the microphone. Check your browser/OS input device or tap Test Mic.',
    };
  }

  if (errorCode === 'network') {
    return {
      nextPhase: 'manual_fallback',
      message:
        'Browser speech-to-text service is unreachable (common in Brave, offline mode, or restricted networks). Use Chrome/Edge online or type below:',
    };
  }

  return {
    nextPhase: 'manual_fallback',
    message: `Speech recognition error (${errorCode}). Please type or use keyboard dictation below:`,
  };
}

export interface MicPreflightResult {
  ok: boolean;
  errorPhase?: 'idle' | 'manual_fallback';
  errorMessage?: string;
}

/**
 * Verifies secure context, microphone permissions, and hardware input availability,
 * immediately releasing any temporary MediaStream tracks so SpeechRecognition
 * never faces an exclusive microphone lock.
 */
export async function ensureMicrophoneReady(options: {
  fromAutoStart?: boolean;
  isSafari?: boolean;
}): Promise<MicPreflightResult> {
  const { fromAutoStart = false, isSafari = false } = options;

  if (typeof window === 'undefined') {
    return { ok: false, errorPhase: 'manual_fallback', errorMessage: 'Microphone is unavailable here.' };
  }

  if (!window.isSecureContext) {
    return {
      ok: false,
      errorPhase: 'manual_fallback',
      errorMessage:
        'Microphone capture requires a secure HTTPS connection (or localhost). Open this app over HTTPS or type below:',
    };
  }

  // Safari needs SpeechRecognition.start() synchronously in the user gesture.
  if (isSafari) {
    return { ok: true };
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    return { ok: true };
  }

  // Check existing permission state if Permissions API supports 'microphone'
  let permState: PermissionState | 'unknown' = 'unknown';
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      permState = status.state;
    }
  } catch {
    permState = 'unknown';
  }

  if (permState === 'denied') {
    return {
      ok: false,
      errorPhase: 'manual_fallback',
      errorMessage:
        'Microphone permission is blocked in your browser. Click the site settings icon in the address bar to allow Microphone, then tap Try Mic:',
    };
  }

  // Already granted: still verify at least one audio input device exists if enumerateDevices is available
  if (permState === 'granted') {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const hasMic = devices.some((d) => d.kind === 'audioinput');
      if (!hasMic) {
        return {
          ok: false,
          errorPhase: 'manual_fallback',
          errorMessage: 'No microphone input device found. Connect a microphone or type below:',
        };
      }
    } catch {
      // Ignore enumerateDevices failures and proceed to SpeechRecognition
    }
    return { ok: true };
  }

  // Permission is 'prompt' or 'unknown': explicitly trigger mic permission & verify hardware,
  // then immediately release the stream tracks before starting SpeechRecognition.
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const tracks = stream.getAudioTracks();
    const hasLiveTrack = tracks.some((t) => t.readyState === 'live');
    stream.getTracks().forEach((t) => t.stop());

    if (!hasLiveTrack) {
      return {
        ok: false,
        errorPhase: 'manual_fallback',
        errorMessage: 'Microphone track is not active. Check your system audio input settings or type below:',
      };
    }

    return { ok: true };
  } catch (err) {
    const errName = err instanceof Error ? err.name : '';
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      if (fromAutoStart) {
        return {
          ok: false,
          errorPhase: 'idle',
          errorMessage: 'Tap the microphone button to allow mic access and start speaking.',
        };
      }
      return {
        ok: false,
        errorPhase: 'manual_fallback',
        errorMessage:
          'Microphone permission was denied. Allow mic access in your browser address bar or type below:',
      };
    }
    if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      return {
        ok: false,
        errorPhase: 'manual_fallback',
        errorMessage: 'No microphone was found on this device. Connect a microphone or type below:',
      };
    }
    if (errName === 'NotReadableError' || errName === 'TrackStartError') {
      return {
        ok: false,
        errorPhase: 'manual_fallback',
        errorMessage:
          'Your microphone is busy or blocked by another application. Close other mic apps or type below:',
      };
    }
    return { ok: true };
  }
}

/**
 * Checks whether at least one audio input device is currently available.
 */
export async function checkHasAudioInput(): Promise<boolean | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return null;
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.some((d) => d.kind === 'audioinput');
  } catch {
    return null;
  }
}
