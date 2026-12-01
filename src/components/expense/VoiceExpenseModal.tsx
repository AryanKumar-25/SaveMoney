'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useExpenseModal } from '@/context/ExpenseModalContext';
import { useAuth } from '@/hooks/useAuth';
import { StorageService } from '@/lib/storage';
import { Category, Account, VoiceSettings } from '@/lib/types';
import { parseExpenseText, ParsedVoiceExpense } from '@/lib/voiceParser';
import { calculateSpendableBudget, calculateSafeToSpendToday } from '@/lib/calculations';
import { formatINR } from '@/lib/formatters';
import { triggerAlertEvaluation } from '@/lib/alertClient';
import {
  SpeechRecognitionEventLike,
  SpeechRecognitionErrorLike,
  VoiceLang,
  accumulateTranscript,
  shouldUseContinuousMode,
  isSafariBrowser,
  classifySpeechError,
  ensureMicrophoneReady,
  checkHasAudioInput,
} from '@/lib/speechRecognition';
import {
  Mic,
  MicOff,
  X,
  Check,
  AlertCircle,
  RotateCcw,
  Tag,
  Sparkles,
  Edit3,
  Volume2,
  Globe,
} from 'lucide-react';

const VOICE_LANG_OPTIONS: { value: VoiceLang; label: string }[] = [
  { value: 'en-IN', label: 'English (IN)' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'hi-IN', label: 'Hindi' },
];

export function VoiceExpenseModal({ onSaved }: { onSaved?: () => void }) {
  const { isVoiceOpen, closeVoiceModal } = useExpenseModal();
  const { user } = useAuth();
  const userId = user?.id;

  // State phases: 'idle' | 'listening' | 'review' | 'manual_fallback'
  const [phase, setPhase] = useState<'idle' | 'listening' | 'review' | 'manual_fallback'>('idle');
  const [audioStage, setAudioStage] = useState<'idle' | 'initializing' | 'capturing' | 'sound'>('idle');
  const [speechLang, setSpeechLang] = useState<VoiceLang>('en-IN');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [fallbackText, setFallbackText] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Mic hardware test state
  const [isTestingMic, setIsTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micTestNote, setMicTestNote] = useState<string | null>(null);

  // Parsed Expense Form fields
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [category, setCategory] = useState('Food');
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [alwaysUseForPayee, setAlwaysUseForPayee] = useState(false);
  const [isPersonPayee, setIsPersonPayee] = useState(false);
  const [parsedResult, setParsedResult] = useState<ParsedVoiceExpense | null>(null);

  // Auto-save countdown
  const [autoSaveSeconds, setAutoSaveSeconds] = useState<number | null>(null);
  const autoSaveTimerRef = useRef<NodeJS.Timeout | null>(null);

  // References and system data
  const [categories, setCategories] = useState<Category[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [merchantRules, setMerchantRules] = useState<Record<string, string>>({});
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>({
    autoSaveConfident: false,
    saveVoiceNoteAsExpenseNote: true,
  });

  // Latest-value refs so async SpeechRecognition callbacks never read stale closures
  const categoriesRef = useRef<Category[]>([]);
  const merchantRulesRef = useRef<Record<string, string>>({});
  const voiceSettingsRef = useRef<VoiceSettings>(voiceSettings);
  const speechLangRef = useRef<VoiceLang>('en-IN');
  const isVoiceOpenRef = useRef(isVoiceOpen);

  useEffect(() => {
    categoriesRef.current = categories;
  }, [categories]);

  useEffect(() => {
    merchantRulesRef.current = merchantRules;
  }, [merchantRules]);

  useEffect(() => {
    voiceSettingsRef.current = voiceSettings;
  }, [voiceSettings]);

  useEffect(() => {
    speechLangRef.current = speechLang;
  }, [speechLang]);

  useEffect(() => {
    isVoiceOpenRef.current = isVoiceOpen;
  }, [isVoiceOpen]);

  const [saving, setSaving] = useState(false);
  const [isSupported, setIsSupported] = useState(true);

  // Speech Recognition refs
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null);
  const silenceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const stopFallbackTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isListeningRef = useRef(false);
  const capturedTextRef = useRef('');
  const finalTranscriptRef = useRef('');
  const hadErrorRef = useRef(false);
  const intentionalStopRef = useRef(false);
  const audioStartedRef = useRef(false);
  const soundDetectedRef = useRef(false);
  const langFallbackAttemptedRef = useRef(false);

  // Mic tester refs
  const micTestStreamRef = useRef<MediaStream | null>(null);
  const micTestContextRef = useRef<AudioContext | null>(null);
  const micTestRafRef = useRef<number | null>(null);
  const micTestTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Format local date for input (YYYY-MM-DD)
  const getLocalDateString = (d: Date = new Date()) => {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  // Check Web Speech API support & saved voice language preference
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const hasSpeech = 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
      setIsSupported(hasSpeech);
      const savedLang = localStorage.getItem('savemoney_voice_lang') as VoiceLang | null;
      if (savedLang && VOICE_LANG_OPTIONS.some((o) => o.value === savedLang)) {
        setSpeechLang(savedLang);
        speechLangRef.current = savedLang;
      }
    }
  }, []);

  const stopMicTest = useCallback(() => {
    if (micTestRafRef.current !== null) {
      cancelAnimationFrame(micTestRafRef.current);
      micTestRafRef.current = null;
    }
    if (micTestTimeoutRef.current) {
      clearTimeout(micTestTimeoutRef.current);
      micTestTimeoutRef.current = null;
    }
    if (micTestStreamRef.current) {
      micTestStreamRef.current.getTracks().forEach((t) => t.stop());
      micTestStreamRef.current = null;
    }
    if (micTestContextRef.current) {
      micTestContextRef.current.close().catch(() => {});
      micTestContextRef.current = null;
    }
    setIsTestingMic(false);
    setMicLevel(0);
  }, []);

  // Load app dependencies (categories, accounts, rules, voice settings)
  const loadDependencies = useCallback(async () => {
    try {
      const [cats, accs, rules, vSettings] = await Promise.all([
        StorageService.getCategories(userId),
        StorageService.getAccounts(userId),
        StorageService.getMerchantRules(),
        StorageService.getVoiceSettings(),
      ]);

      const { unique } = StorageService.deduplicateCategories(cats);
      setCategories(unique);
      categoriesRef.current = unique;
      setAccounts(accs);
      setMerchantRules(rules);
      merchantRulesRef.current = rules;
      setVoiceSettings(vSettings);
      voiceSettingsRef.current = vSettings;

      // Pre-select last used account
      const lastAccId = typeof window !== 'undefined' ? localStorage.getItem('savemoney_last_account_id') : null;
      if (lastAccId && accs.some((a) => a.id === lastAccId)) {
        setSelectedAccountId(lastAccId);
      } else if (accs.length > 0) {
        setSelectedAccountId(accs[0].id);
      }
    } catch (err) {
      console.warn('Failed to load voice dependencies:', err);
    }
  }, [userId]);

  const cancelAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearInterval(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    setAutoSaveSeconds(null);
  }, []);

  const clearRecognitionTimers = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (stopFallbackTimerRef.current) {
      clearTimeout(stopFallbackTimerRef.current);
      stopFallbackTimerRef.current = null;
    }
  }, []);

  // Process text using parseExpenseText with always-fresh refs
  const processTranscript = useCallback((textToParse: string) => {
    const parsed = parseExpenseText(textToParse, {
      merchantRules: merchantRulesRef.current,
      categories: categoriesRef.current.map((c) => c.name),
      referenceDate: new Date(),
    });

    setParsedResult(parsed);
    setAmount(parsed.amount !== null ? String(parsed.amount) : '');
    setMerchant(parsed.merchant || '');
    setCategory(parsed.category || 'Food');
    setDate(parsed.date ? parsed.date.slice(0, 10) : getLocalDateString());
    setNote(parsed.note || textToParse);
    setIsPersonPayee(parsed.isPersonPayee);

    // If payee is unknown person without saved rule, check "Always use" by default to guide user
    if (parsed.isPersonPayee && !parsed.matchedRule) {
      setAlwaysUseForPayee(true);
    }

    setPhase('review');
    setAudioStage('idle');

    // Auto-save check: if all fields confident and setting enabled
    if (
      voiceSettingsRef.current.autoSaveConfident &&
      parsed.amount !== null &&
      parsed.confidence.amount === 'high' &&
      parsed.confidence.category === 'high' &&
      parsed.confidence.merchant === 'high' &&
      parsed.confidence.date === 'high'
    ) {
      startAutoSaveCountdown(parsed);
    }
  }, []);

  // Stop listening cleanup: uses .stop() when finalizing so buffered audio is preserved
  const stopListening = useCallback(
    (shouldParse = true) => {
      clearRecognitionTimers();

      if (!shouldParse) {
        intentionalStopRef.current = true;
        isListeningRef.current = false;
        setAudioStage('idle');

        if (recognitionRef.current) {
          const rec = recognitionRef.current;
          recognitionRef.current = null;
          try {
            rec.abort();
          } catch {}
        }
        return;
      }

      const currentRecognition = recognitionRef.current;
      if (currentRecognition && isListeningRef.current) {
        try {
          currentRecognition.stop();
        } catch {
          isListeningRef.current = false;
          recognitionRef.current = null;
          setAudioStage('idle');
          const text = capturedTextRef.current.trim();
          if (text) {
            processTranscript(text);
          } else {
            setPhase('idle');
          }
          return;
        }

        // Safety fallback in case a browser fails to fire onend after stop()
        stopFallbackTimerRef.current = setTimeout(() => {
          stopFallbackTimerRef.current = null;
          if (!isListeningRef.current) return;
          isListeningRef.current = false;
          intentionalStopRef.current = true;
          if (recognitionRef.current) {
            try {
              recognitionRef.current.abort();
            } catch {}
            recognitionRef.current = null;
          }
          setAudioStage('idle');
          const text = capturedTextRef.current.trim();
          if (text) {
            processTranscript(text);
          } else {
            setPhase('idle');
            setErrorMessage("Didn't hear anything. Check your microphone or tap to speak again.");
          }
        }, 700);
      } else {
        isListeningRef.current = false;
        setAudioStage('idle');
        const text = capturedTextRef.current.trim();
        if (text) {
          processTranscript(text);
        } else {
          setPhase('idle');
        }
      }
    },
    [clearRecognitionTimers, processTranscript]
  );

  // Separate dependency loading so auth updates never abort active speech capture
  useEffect(() => {
    if (isVoiceOpen) {
      loadDependencies();
    }
  }, [isVoiceOpen, loadDependencies]);

  // Modal open/close lifecycle
  useEffect(() => {
    if (isVoiceOpen) {
      setPhase('idle');
      setAudioStage('idle');
      setLiveTranscript('');
      setFallbackText('');
      setErrorMessage(null);
      setMicTestNote(null);
      setAmount('');
      setMerchant('');
      setCategory('Food');
      setDate(getLocalDateString());
      setNote('');
      setAlwaysUseForPayee(false);
      setIsPersonPayee(false);
      setParsedResult(null);
      setAutoSaveSeconds(null);
      capturedTextRef.current = '';
      finalTranscriptRef.current = '';
      langFallbackAttemptedRef.current = false;

      // Start listening right after modal opens (preserve user activation)
      const startTimer = setTimeout(() => {
        handleStartListening({ fromAutoStart: true });
      }, 50);

      return () => {
        clearTimeout(startTimer);
        stopListening(false);
        stopMicTest();
        cancelAutoSave();
      };
    } else {
      stopListening(false);
      stopMicTest();
      cancelAutoSave();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVoiceOpen]);

  const startAutoSaveCountdown = (parsed: ParsedVoiceExpense) => {
    cancelAutoSave();
    let count = 3;
    setAutoSaveSeconds(count);

    autoSaveTimerRef.current = setInterval(() => {
      count -= 1;
      if (count <= 0) {
        cancelAutoSave();
        handleSave(parsed);
      } else {
        setAutoSaveSeconds(count);
      }
    }, 1000);
  };

  // Start Speech Capture
  const handleStartListening = async (options?: {
    fromAutoStart?: boolean;
    langOverride?: VoiceLang;
  }) => {
    const fromAutoStart = options?.fromAutoStart ?? false;
    const langOverride = options?.langOverride;

    cancelAutoSave();
    stopMicTest();
    setMicTestNote(null);
    setErrorMessage(null);

    // Abort any leftover session cleanly before starting a new one
    if (recognitionRef.current) {
      intentionalStopRef.current = true;
      try {
        recognitionRef.current.abort();
      } catch {}
      recognitionRef.current = null;
    }
    clearRecognitionTimers();
    isListeningRef.current = false;

    // Detect iOS Standalone PWA environment where Web Speech API is frequently unavailable
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const isIOS = /iPad|iPhone|iPod/.test(ua);
    const isStandalone =
      typeof window !== 'undefined' &&
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (Boolean((window.navigator as any).standalone) || window.matchMedia('(display-mode: standalone)').matches);

    if (isIOS && isStandalone && !('webkitSpeechRecognition' in window)) {
      setPhase('manual_fallback');
      setErrorMessage('Speech recognition is limited in iOS Home Screen apps. Use the keyboard dictation mic below:');
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setPhase('manual_fallback');
      setErrorMessage(
        'Microphone capture requires a secure HTTPS connection (or localhost). Open this app over HTTPS or type below:'
      );
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const SpeechClass = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechClass) {
      setPhase('manual_fallback');
      setErrorMessage(
        'Speech recognition is not supported in this browser (try Chrome or Edge). Please type or use your keyboard dictation:'
      );
      return;
    }

    const isSafari = isSafariBrowser(ua);

    // For non-Safari browsers, verify mic permission & hardware and release stream before SpeechRecognition
    if (!isSafari) {
      const preflight = await ensureMicrophoneReady({ fromAutoStart, isSafari: false });
      if (!isVoiceOpenRef.current) return;
      if (!preflight.ok) {
        setPhase(preflight.errorPhase || 'manual_fallback');
        setAudioStage('idle');
        if (preflight.errorMessage) {
          setErrorMessage(preflight.errorMessage);
        }
        return;
      }
    }

    if (!langOverride) {
      langFallbackAttemptedRef.current = false;
    }

    try {
      const activeLang = langOverride || speechLangRef.current || 'en-IN';
      const recognition = new SpeechClass();
      recognition.lang = activeLang;
      recognition.interimResults = true;
      recognition.continuous = shouldUseContinuousMode(ua);
      recognition.maxAlternatives = 1;

      capturedTextRef.current = '';
      finalTranscriptRef.current = '';
      hadErrorRef.current = false;
      intentionalStopRef.current = false;
      audioStartedRef.current = false;
      soundDetectedRef.current = false;

      recognition.onstart = () => {
        isListeningRef.current = true;
        setPhase('listening');
        setAudioStage('initializing');
        setLiveTranscript('');
      };

      recognition.onaudiostart = () => {
        audioStartedRef.current = true;
        setAudioStage((prev) => (prev === 'sound' ? 'sound' : 'capturing'));
      };

      recognition.onsoundstart = () => {
        soundDetectedRef.current = true;
        setAudioStage('sound');
      };

      recognition.onspeechstart = () => {
        soundDetectedRef.current = true;
        setAudioStage('sound');
      };

      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        soundDetectedRef.current = true;
        setAudioStage('sound');

        const { finalTranscript, combined } = accumulateTranscript(
          event.results,
          event.resultIndex,
          finalTranscriptRef.current
        );

        finalTranscriptRef.current = finalTranscript;
        capturedTextRef.current = combined;
        setLiveTranscript(combined);

        // Reset silence timer on every speech event
        if (silenceTimerRef.current) {
          clearTimeout(silenceTimerRef.current);
        }

        // Auto-stop after 1.5 seconds of silence (only if we captured text)
        silenceTimerRef.current = setTimeout(() => {
          if (isListeningRef.current && capturedTextRef.current.trim()) {
            stopListening(true);
          }
        }, 1500);
      };

      recognition.onerror = (event: SpeechRecognitionErrorLike) => {
        if (intentionalStopRef.current && event.error === 'aborted') {
          return;
        }
        console.warn('Speech recognition error:', event.error);
        hadErrorRef.current = true;
        clearRecognitionTimers();

        if (event.error === 'language-not-supported' && !langFallbackAttemptedRef.current && activeLang !== 'en-US') {
          langFallbackAttemptedRef.current = true;
          intentionalStopRef.current = true;
          try {
            recognition.abort();
          } catch {}
          recognitionRef.current = null;
          isListeningRef.current = false;
          handleStartListening({ fromAutoStart: false, langOverride: 'en-US' });
          return;
        }

        if (event.error === 'audio-capture') {
          checkHasAudioInput().then((hasInput) => {
            if (!isVoiceOpenRef.current) return;
            const classified = classifySpeechError(event.error, {
              fromAutoStart,
              audioStarted: audioStartedRef.current,
              hasAudioInput: hasInput,
              langFallbackAttempted: langFallbackAttemptedRef.current,
              currentLang: activeLang,
            });
            setPhase(classified.nextPhase);
            setAudioStage('idle');
            if (classified.message) setErrorMessage(classified.message);
          });
          return;
        }

        const classified = classifySpeechError(event.error, {
          fromAutoStart,
          audioStarted: audioStartedRef.current,
          langFallbackAttempted: langFallbackAttemptedRef.current,
          currentLang: activeLang,
        });

        if (classified.shouldIgnore) return;

        setPhase(classified.nextPhase);
        setAudioStage('idle');
        if (classified.message) {
          setErrorMessage(classified.message);
        }
      };

      recognition.onend = () => {
        clearRecognitionTimers();
        const wasListening = isListeningRef.current;
        isListeningRef.current = false;
        recognitionRef.current = null;
        setAudioStage('idle');

        if (intentionalStopRef.current) {
          return;
        }

        const finalText = capturedTextRef.current.trim();
        if (finalText) {
          processTranscript(finalText);
          return;
        }

        // Preserve phase and message already set by onerror
        if (hadErrorRef.current) {
          return;
        }

        if (wasListening) {
          setPhase('idle');
          if (!soundDetectedRef.current) {
            setErrorMessage(
              audioStartedRef.current
                ? "Didn't hear any speech. Check that your mic isn't muted, then tap to try again."
                : 'No audio was captured. Tap Test Mic below to verify your microphone input.'
            );
          }
        }
      };

      recognitionRef.current = recognition;
      setPhase('listening');
      setAudioStage('initializing');
      recognition.start();
    } catch (err) {
      console.warn('Failed to start speech recognition:', err);
      isListeningRef.current = false;
      recognitionRef.current = null;
      setAudioStage('idle');
      if (fromAutoStart) {
        setPhase('idle');
        setErrorMessage('Tap the microphone button to start speaking.');
      } else {
        setPhase('manual_fallback');
        setErrorMessage('Could not access microphone. Please type or use keyboard dictation:');
      }
    }
  };

  // Live hardware mic diagnostic using Web Audio API
  const handleTestMicrophone = async () => {
    if (isTestingMic) {
      stopMicTest();
      return;
    }

    stopListening(false);
    setMicTestNote(null);
    setErrorMessage(null);

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setMicTestNote('Microphone requires HTTPS or localhost.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicTestNote('Browser does not support microphone testing.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micTestStreamRef.current = stream;

      const AudioCtx =
        window.AudioContext ||
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).webkitAudioContext;
      if (!AudioCtx) {
        stream.getTracks().forEach((t) => t.stop());
        micTestStreamRef.current = null;
        setMicTestNote('Microphone permission is granted and device is active.');
        return;
      }

      const audioCtx = new AudioCtx();
      micTestContextRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let peakSeen = 0;
      setIsTestingMic(true);

      const tick = () => {
        analyser.getByteTimeDomainData(dataArray);
        let maxDev = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const dev = Math.abs(dataArray[i] - 128);
          if (dev > maxDev) maxDev = dev;
        }
        const normalized = Math.min(100, Math.round((maxDev / 48) * 100));
        if (normalized > peakSeen) peakSeen = normalized;
        setMicLevel(normalized);
        micTestRafRef.current = requestAnimationFrame(tick);
      };
      micTestRafRef.current = requestAnimationFrame(tick);

      micTestTimeoutRef.current = setTimeout(() => {
        stopMicTest();
        if (peakSeen >= 5) {
          setMicTestNote('Microphone is working and receiving audio! Tap Start Speaking.');
        } else {
          setMicTestNote(
            'Microphone connected, but 0 audio detected. Check your OS input device or unmute your mic.'
          );
        }
      }, 4000);
    } catch (err) {
      stopMicTest();
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setMicTestNote('Microphone permission denied. Enable Microphone in your browser address bar.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setMicTestNote('No microphone hardware detected on this device.');
      } else {
        setMicTestNote('Could not access microphone (check if another app is using it).');
      }
    }
  };

  const handleLanguageChange = (nextLang: VoiceLang) => {
    setSpeechLang(nextLang);
    speechLangRef.current = nextLang;
    if (typeof window !== 'undefined') {
      localStorage.setItem('savemoney_voice_lang', nextLang);
    }
    if (phase === 'listening') {
      handleStartListening({ fromAutoStart: false, langOverride: nextLang });
    }
  };

  const handleManualFallbackSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!fallbackText.trim()) return;
    processTranscript(fallbackText.trim());
  };

  const handleSave = async (overrideParsed?: ParsedVoiceExpense) => {
    cancelAutoSave();
    const finalAmount = parseFloat(amount || (overrideParsed?.amount ? String(overrideParsed.amount) : '0'));

    if (isNaN(finalAmount) || finalAmount <= 0) {
      setErrorMessage('Please provide an expense amount greater than 0.');
      return;
    }

    const finalMerchant = merchant.trim() || overrideParsed?.merchant || '';
    const finalCategory = category || overrideParsed?.category || 'Food';
    const finalDateStr = date || getLocalDateString();
    const isoDate = new Date(finalDateStr).toISOString();
    const finalNote = voiceSettingsRef.current.saveVoiceNoteAsExpenseNote
      ? (note.trim() || overrideParsed?.note || liveTranscript.trim() || undefined)
      : undefined;

    setSaving(true);
    setErrorMessage(null);

    try {
      // 1. Save merchant rule if user checked "Always use this category for [payee]"
      if (alwaysUseForPayee && finalMerchant) {
        await StorageService.setMerchantRule(finalMerchant, finalCategory);
      }

      // 2. Remember last used account
      if (selectedAccountId && typeof window !== 'undefined') {
        localStorage.setItem('savemoney_last_account_id', selectedAccountId);
      }

      // 3. Add Expense
      await StorageService.addExpense(
        {
          account_id: selectedAccountId || null,
          amount: finalAmount,
          category: finalCategory,
          note: finalNote,
          merchant: finalMerchant || undefined,
          date: isoDate,
          source: 'manual',
        },
        userId
      );

      // 4. Calculate new safe-to-spend today for instant feedback toast
      const expenseMonth = isoDate.slice(0, 7);
      let safeToSpendNotice = '';
      try {
        const [budgetData, summary, transfers, adjustments] = await Promise.all([
          StorageService.getMonthlyBudget(expenseMonth, userId),
          StorageService.getMonthSpendingSummary(expenseMonth, userId),
          StorageService.getExtraMoneyTransfers(userId),
          StorageService.getBalanceAdjustments(userId),
        ]);

        if (budgetData.budget) {
          const fixedExpenses = await StorageService.getFixedExpenses(expenseMonth, userId);
          const totalFixed = fixedExpenses.reduce((s, f) => s + f.amount, 0);
          const totalTransfers = transfers
            .filter((t) => t.month === expenseMonth)
            .reduce((s, t) => s + t.amount, 0);
          const totalAdjustments = adjustments
            .filter((a) => a.month === expenseMonth)
            .reduce((s, a) => s + a.amount, 0);

          const spendable = calculateSpendableBudget(
            budgetData.budget.income,
            totalFixed,
            budgetData.budget.savings_target,
            totalTransfers,
            totalAdjustments
          );
          const safeResult = calculateSafeToSpendToday(
            spendable.spendableBudget,
            summary.spentSoFarThisMonth,
            summary.spentToday,
            new Date(isoDate)
          );
          safeToSpendNotice = ` Safe to spend today: ${formatINR(safeResult.safeToSpendRemainingToday)}`;
        }
      } catch (err) {
        console.warn('Could not compute safe to spend for toast:', err);
      }

      // 5. Trigger alert evaluation server-side
      await triggerAlertEvaluation({
        userId,
        month: expenseMonth,
        lastExpense: {
          amount: finalAmount,
          merchant: finalMerchant || undefined,
          category: finalCategory,
          note: finalNote,
          date: isoDate,
        },
        showToasts: true,
      });

      // 6. Surface success toast
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('savemoney-show-toast', {
            detail: {
              message: `Saved ${formatINR(finalAmount)} for ${finalMerchant || finalCategory}!${safeToSpendNotice}`,
              severity: 'info',
            },
          })
        );
        window.dispatchEvent(new Event('savemoney-expense-updated'));
      }

      onSaved?.();
      closeVoiceModal();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save expense');
    } finally {
      setSaving(false);
    }
  };

  if (!isVoiceOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-navy-900/60 backdrop-blur-sm animate-fadeIn p-0 sm:p-4"
      onClick={cancelAutoSave}
    >
      <div
        className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl shadow-2xl border border-slate-100 dark:border-slate-800 overflow-hidden flex flex-col max-h-[92vh] animate-slideUp sm:animate-scaleUp relative"
        onClick={(e) => {
          e.stopPropagation();
          cancelAutoSave();
        }}
      >
        {/* Mobile Swipe Handle Pill */}
        <div className="w-12 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full mx-auto my-2.5 sm:hidden shrink-0" />

        {/* Top Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-brand-600 via-brand-primary to-amber-400 text-white flex items-center justify-center shadow-sm">
              <Mic className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-black text-navy-900 dark:text-white tracking-tight">
                Voice Expense Entry
              </h3>
              <p className="text-[11px] text-slate-400">
                Speak naturally in English, Hindi, or Hinglish
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={closeVoiceModal}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            aria-label="Close voice modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Auto-Save Countdown Banner (if enabled) */}
        {autoSaveSeconds !== null && (
          <div className="bg-amber-500 text-white px-4 py-2 flex items-center justify-between text-xs font-bold shadow-inner animate-pulse">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4" />
              <span>Auto-saving in {autoSaveSeconds}s... Tap anywhere to edit</span>
            </div>
            <button
              type="button"
              onClick={cancelAutoSave}
              className="underline hover:text-amber-100 text-[11px]"
            >
              Pause
            </button>
          </div>
        )}

        {/* Content Body */}
        <div className="p-5 sm:p-6 overflow-y-auto flex-1 space-y-4">
          {/* Error Banner */}
          {errorMessage && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-500 mt-0.5" />
              <div className="flex-1">{errorMessage}</div>
            </div>
          )}

          {/* PHASE 1 & 2: LISTENING OR IDLE */}
          {(phase === 'listening' || phase === 'idle') && (
            <div className="flex flex-col items-center justify-center py-6 text-center space-y-5">
              {/* Pulsing Mic Button */}
              <div className="relative flex items-center justify-center">
                {phase === 'listening' && (
                  <>
                    <span className="absolute w-28 h-28 rounded-full bg-brand-primary/20 animate-ping" />
                    <span className="absolute w-36 h-36 rounded-full bg-brand-primary/10 animate-pulse" />
                  </>
                )}
                <button
                  type="button"
                  onClick={phase === 'listening' ? () => stopListening(true) : () => handleStartListening()}
                  className={`relative z-10 w-24 h-24 rounded-full flex items-center justify-center text-white shadow-2xl transition-transform active:scale-95 ${
                    phase === 'listening'
                      ? 'bg-gradient-to-tr from-brand-600 via-brand-primary to-amber-400 shadow-brand-500/50'
                      : 'bg-slate-700 dark:bg-slate-800 hover:bg-brand-primary'
                  }`}
                  aria-label={phase === 'listening' ? 'Stop listening' : 'Start listening'}
                >
                  {phase === 'listening' ? (
                    <Mic className="w-10 h-10 animate-bounce" />
                  ) : (
                    <MicOff className="w-10 h-10 text-slate-300" />
                  )}
                </button>
              </div>

              {/* Status indicator */}
              <div>
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      phase === 'listening'
                        ? audioStage === 'sound'
                          ? 'bg-emerald-500 animate-ping'
                          : audioStage === 'capturing'
                          ? 'bg-emerald-500 animate-pulse'
                          : 'bg-amber-400 animate-pulse'
                        : 'bg-slate-400'
                    }`}
                  />
                  <span>
                    {phase === 'listening'
                      ? audioStage === 'sound'
                        ? 'Hearing audio...'
                        : audioStage === 'capturing'
                        ? 'Listening — Mic active'
                        : 'Connecting mic...'
                      : 'Tap mic to start speaking'}
                  </span>
                </div>
                <h4 className="text-sm font-bold text-navy-900 dark:text-white">
                  {phase === 'listening'
                    ? audioStage === 'sound'
                      ? 'Keep speaking'
                      : 'Speak clearly'
                    : 'Ready when you are'}
                </h4>
              </div>

              {/* Language selector pills */}
              <div className="flex items-center justify-center gap-1.5 flex-wrap">
                <Globe className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
                {VOICE_LANG_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleLanguageChange(opt.value)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors ${
                      speechLang === opt.value
                        ? 'bg-brand-primary text-white shadow-xs'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Live Transcript Display Box */}
              <div className="w-full min-h-[72px] p-3.5 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200/80 dark:border-slate-800 text-xs sm:text-sm text-slate-700 dark:text-slate-200 font-medium text-left flex items-center justify-center">
                {liveTranscript ? (
                  <p className="w-full italic text-brand-primary dark:text-brand-400">&ldquo;{liveTranscript}&rdquo;</p>
                ) : (
                  <p className="text-slate-400 text-center text-xs">
                    Try: &ldquo;Spent 200 on chai at tapri&rdquo;, &ldquo;Atul ko 500 diye&rdquo;, or &ldquo;Auto 60&rdquo;
                  </p>
                )}
              </div>

              {/* Mic Hardware Level Tester */}
              {(isTestingMic || micTestNote) && (
                <div className="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200/80 dark:border-slate-800 space-y-2 text-left">
                  {isTestingMic && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <span className="flex items-center gap-1.5">
                          <Volume2 className="w-3.5 h-3.5 text-brand-primary" />
                          Speak to test microphone level...
                        </span>
                        <span>{micLevel}%</span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-75"
                          style={{ width: `${micLevel}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {micTestNote && (
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{micTestNote}</p>
                  )}
                </div>
              )}

              {/* Action buttons during listening */}
              <div className="flex items-center gap-2.5 w-full pt-2">
                {phase === 'listening' ? (
                  <button
                    type="button"
                    onClick={() => stopListening(true)}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-brand-primary hover:bg-brand-600 text-white font-bold text-xs shadow-md shadow-brand-500/20 transition-all flex items-center justify-center gap-2"
                  >
                    <Check className="w-4 h-4" />
                    <span>Done Speaking</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleStartListening()}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-brand-primary hover:bg-brand-600 text-white font-bold text-xs shadow-md shadow-brand-500/20 transition-all flex items-center justify-center gap-2"
                  >
                    <Mic className="w-4 h-4" />
                    <span>Start Speaking</span>
                  </button>
                )}

                {phase === 'idle' && (
                  <button
                    type="button"
                    onClick={handleTestMicrophone}
                    className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold text-xs transition-colors flex items-center gap-1.5"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>{isTestingMic ? 'Stop Test' : 'Test Mic'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    stopListening(false);
                    stopMicTest();
                    setPhase('manual_fallback');
                  }}
                  className="py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold text-xs transition-colors flex items-center gap-1.5"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Type Instead</span>
                </button>
              </div>
            </div>
          )}

          {/* PHASE 3: MANUAL FALLBACK / TYPE INSTEAD */}
          {phase === 'manual_fallback' && (
            <form onSubmit={handleManualFallbackSubmit} className="space-y-4 py-2">
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-navy-900 dark:text-white">
                  Type your expense or use keyboard dictation:
                </label>
                <textarea
                  rows={3}
                  value={fallbackText}
                  onChange={(e) => setFallbackText(e.target.value)}
                  placeholder="e.g. Spent 200 on food at canteen, or paid 350 to Rahul yesterday"
                  className="w-full text-xs sm:text-sm p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-navy-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500 placeholder:text-slate-400"
                  autoFocus
                />
              </div>

              {(isTestingMic || micTestNote) && (
                <div className="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200/80 dark:border-slate-800 space-y-2 text-left">
                  {isTestingMic && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <span className="flex items-center gap-1.5">
                          <Volume2 className="w-3.5 h-3.5 text-brand-primary" />
                          Speak to test microphone level...
                        </span>
                        <span>{micLevel}%</span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-75"
                          style={{ width: `${micLevel}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {micTestNote && (
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{micTestNote}</p>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  disabled={!fallbackText.trim()}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-brand-primary hover:bg-brand-600 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-brand-500/20 transition-all flex items-center justify-center gap-1.5"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Parse & Review</span>
                </button>

                <button
                  type="button"
                  onClick={handleTestMicrophone}
                  className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold text-xs transition-colors flex items-center gap-1"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>{isTestingMic ? 'Stop' : 'Test Mic'}</span>
                </button>

                {isSupported && (
                  <button
                    type="button"
                    onClick={() => handleStartListening()}
                    className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold text-xs transition-colors flex items-center gap-1"
                  >
                    <Mic className="w-3.5 h-3.5" />
                    <span>Try Mic</span>
                  </button>
                )}
              </div>
            </form>
          )}

          {/* PHASE 4: CONFIRMATION & REVIEW CARD */}
          {phase === 'review' && (
            <div className="space-y-4">
              {/* Original spoken note display */}
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200/70 dark:border-slate-800 flex items-start gap-2">
                <Mic className="w-3.5 h-3.5 text-brand-primary shrink-0 mt-0.5" />
                <div className="text-xs text-slate-600 dark:text-slate-300 italic flex-1">
                  &ldquo;{note || liveTranscript}&rdquo;
                </div>
                <button
                  type="button"
                  onClick={() => handleStartListening()}
                  className="text-[11px] text-brand-primary hover:underline font-bold shrink-0 flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Re-speak</span>
                </button>
              </div>

              {/* Confirmation Form */}
              <div className="space-y-3">
                {/* Amount Field */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                      Amount (₹) *
                    </label>
                    {parsedResult?.confidence.amount === 'low' && (
                      <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                        Check amount
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-extrabold text-slate-400">
                      ₹
                    </span>
                    <input
                      type="number"
                      step="any"
                      min="0.01"
                      required
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder="0.00"
                      className={`w-full text-lg font-black pl-8 pr-4 py-2 rounded-xl border focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white dark:bg-slate-800 text-navy-900 dark:text-white ${
                        parsedResult?.confidence.amount === 'low'
                          ? 'border-amber-400 bg-amber-50/20 dark:bg-amber-950/20'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  {!amount && (
                    <p className="text-[11px] text-rose-500 font-semibold mt-1">
                      Amount is required. Please type or speak the amount.
                    </p>
                  )}
                </div>

                {/* Merchant / Payee */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                      Payee / Merchant
                    </label>
                    {parsedResult?.confidence.merchant === 'low' && (
                      <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                        Verify payee
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={merchant}
                    onChange={(e) => setMerchant(e.target.value)}
                    placeholder="e.g. Swiggy, Canteen, Atul, Metro"
                    className={`w-full text-xs sm:text-sm px-3.5 py-2 rounded-xl border focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white dark:bg-slate-800 text-navy-900 dark:text-white ${
                      parsedResult?.confidence.merchant === 'low'
                        ? 'border-amber-400 bg-amber-50/20 dark:bg-amber-950/20'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                </div>

                {/* Category */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                      Category
                    </label>
                    {(parsedResult?.confidence.category === 'low' || category === 'Needs review') && (
                      <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                        Needs review
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className={`w-full text-xs sm:text-sm pl-3.5 pr-8 py-2 rounded-xl border appearance-none focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white dark:bg-slate-800 text-navy-900 dark:text-white font-medium ${
                        parsedResult?.confidence.category === 'low' || category === 'Needs review'
                          ? 'border-amber-400 bg-amber-50/20 dark:bg-amber-950/20'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.name}>
                          {cat.name}
                        </option>
                      ))}
                      {/* Ensure 'Needs review' is available if inferred */}
                      {!categories.some((c) => c.name === 'Needs review') && (
                        <option value="Needs review">Needs review</option>
                      )}
                    </select>
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                      ▾
                    </div>
                  </div>
                </div>

                {/* Always use this category for payee checkbox */}
                {merchant.trim() && (
                  <label className="flex items-center gap-2.5 p-2 rounded-xl bg-slate-50 dark:bg-slate-850 border border-slate-200/60 dark:border-slate-800 cursor-pointer select-none text-xs text-slate-700 dark:text-slate-300 font-medium">
                    <input
                      type="checkbox"
                      checked={alwaysUseForPayee}
                      onChange={(e) => setAlwaysUseForPayee(e.target.checked)}
                      className="w-4 h-4 rounded text-brand-primary focus:ring-brand-500 border-slate-300 dark:border-slate-600"
                    />
                    <span>
                      Always use <strong>{category}</strong> for &ldquo;{merchant.trim()}&rdquo;
                    </span>
                  </label>
                )}

                {/* Paid With (Account) */}
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Paid With
                  </label>
                  <div className="relative">
                    <select
                      value={selectedAccountId}
                      onChange={(e) => setSelectedAccountId(e.target.value)}
                      className="w-full text-xs sm:text-sm pl-3.5 pr-8 py-2 rounded-xl border border-slate-200 dark:border-slate-700 appearance-none focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white dark:bg-slate-800 text-navy-900 dark:text-white font-medium"
                    >
                      <option value="">Default / Cash / None</option>
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.nickname} {acc.last_4_digits ? `(••${acc.last_4_digits})` : ''} - {acc.type}
                        </option>
                      ))}
                    </select>
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                      ▾
                    </div>
                  </div>
                </div>

                {/* Date */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                      Date
                    </label>
                    {parsedResult?.confidence.date === 'low' && (
                      <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                        Verify date
                      </span>
                    )}
                  </div>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full text-xs sm:text-sm px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white dark:bg-slate-800 text-navy-900 dark:text-white font-medium"
                  />
                </div>
              </div>

              {/* Confirmation Actions */}
              <div className="pt-2 flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleSave()}
                  disabled={saving || !amount || parseFloat(amount) <= 0}
                  className="flex-1 py-3 px-4 rounded-xl bg-gradient-to-tr from-brand-600 via-brand-primary to-amber-500 hover:from-brand-500 hover:to-amber-400 disabled:opacity-50 text-white font-black text-xs sm:text-sm shadow-lg shadow-brand-500/25 active:scale-95 transition-all flex items-center justify-center gap-2"
                >
                  <Check className="w-4 h-4 stroke-[2.5]" />
                  <span>{saving ? 'Saving...' : 'Save Expense'}</span>
                </button>

                <button
                  type="button"
                  onClick={closeVoiceModal}
                  disabled={saving}
                  className="py-3 px-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold text-xs sm:text-sm transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
