import { useRef, useState, type FormEvent } from 'react';
import { ApiError, askMatch } from '../lib/api';

interface AskMatchProps {
  matchId: string;
}

interface QaItem {
  id: number;
  question: string;
  answer: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly 0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  readonly results: {
    readonly 0: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechWindow extends Window {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
}

const SUGGESTED_QUESTIONS: readonly string[] = [
  'Who is the top scorer?',
  'Best bowler so far?',
  'Current run rate?',
  'Last 6 balls',
];

function getSpeechConstructor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as SpeechWindow;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function AskMatch({ matchId }: AskMatchProps) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<QaItem[]>([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [speakAnswers, setSpeakAnswers] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const nextIdRef = useRef(1);

  const speechSupported = getSpeechConstructor() !== null;

  const speakText = (text: string) => {
    if (!speakAnswers || typeof window === 'undefined') return;
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.02;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore synthesis errors.
    }
  };

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || asking) return;
    setError(null);
    setAsking(true);

    try {
      const res = await askMatch(matchId, trimmed);
      setItems((prev) => [
        ...prev,
        { id: nextIdRef.current++, question: trimmed, answer: res.answer },
      ]);
      setQuestion('');
      speakText(res.answer);
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to reach Ask the Match right now.',
      );
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const handleVoiceToggle = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const Ctor = getSpeechConstructor();
    if (!Ctor) {
      setError('Voice recognition is not supported in this browser.');
      return;
    }

    setError(null);
    const recognition = new Ctor();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      setQuestion(transcript);
      void submitQuestion(transcript);
    };

    recognition.onerror = () => {
      setListening(false);
      setError('Could not capture voice input. Try again or type your question.');
    };

    recognition.onend = () => {
      setListening(false);
    };

    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  return (
    <section className="flex h-[520px] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/55">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-white">Ask the Match</h2>
          <p className="text-[10px] text-emerald-400">
            Grounded strictly in live match stats
          </p>
        </div>

        <button
          type="button"
          aria-pressed={speakAnswers}
          aria-label={speakAnswers ? 'Disable spoken answers' : 'Enable spoken answers'}
          onClick={() => setSpeakAnswers((prev) => !prev)}
          className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
            speakAnswers
              ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
              : 'border-slate-700 text-slate-400 hover:text-white'
          }`}
        >
          {speakAnswers ? 'Voice On' : 'Voice Off'}
        </button>
      </div>

      {/* Suggested Chips */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-800/80 bg-slate-950/40 px-4 py-2.5">
        {SUGGESTED_QUESTIONS.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={asking}
            onClick={() => void submitQuestion(chip)}
            className="rounded-full border border-emerald-700/50 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-900/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:opacity-50"
          >
            {chip}
          </button>
        ))}
      </div>

      <div
        className="flex-1 space-y-3 overflow-y-auto px-4 py-3"
        aria-live="polite"
        aria-label="Ask the Match conversation"
      >
        {items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm font-semibold text-slate-300">
              Ask any stat from this match
            </p>
            <p className="mt-1 max-w-[240px] text-xs text-slate-500">
              Out-of-scope questions (like weather or career stats) are strictly refused.
            </p>
          </div>
        ) : (
          items.map((item) => (
            <div key={item.id} className="space-y-1.5">
              <div className="flex justify-end">
                <p className="max-w-[85%] rounded-2xl bg-emerald-500/20 px-3 py-2 text-xs text-emerald-50 ring-1 ring-emerald-500/40">
                  {item.question}
                </p>
              </div>
              <div className="flex justify-start">
                <p className="max-w-[90%] rounded-2xl bg-slate-800 px-3 py-2 text-xs leading-relaxed text-slate-100">
                  {item.answer}
                </p>
              </div>
            </div>
          ))
        )}

        {asking && (
          <div className="commentary-shimmer h-8 w-3/4 rounded-xl" aria-label="Analyzing match data" />
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="border-t border-rose-500/30 bg-rose-950/50 px-4 py-2 text-xs text-rose-200"
        >
          {error}
        </p>
      )}

      <form
        className="flex items-center gap-2 border-t border-slate-800 bg-slate-950/70 p-3"
        onSubmit={handleSubmit}
      >
        <input
          type="text"
          maxLength={400}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          disabled={asking}
          aria-label="Ask a question about this match"
          placeholder="Ask about scores, batters, bowlers..."
          className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus-visible:border-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/50 disabled:opacity-60"
        />

        {speechSupported && (
          <button
            type="button"
            onClick={handleVoiceToggle}
            aria-label={listening ? 'Stop voice question' : 'Ask using voice'}
            aria-pressed={listening}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
              listening
                ? 'border-rose-400 bg-rose-500/25 text-rose-200 animate-pulse'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/60 hover:text-emerald-300'
            }`}
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3" strokeLinecap="round" />
            </svg>
          </button>
        )}

        <button
          type="submit"
          disabled={asking || !question.trim()}
          className="shrink-0 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Ask
        </button>
      </form>
    </section>
  );
}
