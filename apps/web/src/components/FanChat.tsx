import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, postChatMessage } from '../lib/api';
import type { ChatMessage, User } from '../lib/types';

interface FanChatProps {
  matchId: string;
  user: User | null;
  messages: ChatMessage[];
  onMessageSent: (message: ChatMessage) => void;
  onOpenAuth: () => void;
}

export function FanChat({
  matchId,
  user,
  messages,
  onMessageSent,
  onOpenAuth,
}: FanChatProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [rateLimitSec, setRateLimitSec] = useState(0);
  const [warning, setWarning] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  useEffect(() => {
    if (rateLimitSec <= 0) return;
    const id = window.setInterval(() => {
      setRateLimitSec((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [rateLimitSec]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setWarning(null);

    if (!user) {
      onOpenAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed || rateLimitSec > 0) return;

    setSending(true);
    try {
      const res = await postChatMessage(matchId, trimmed);
      onMessageSent(res.message);
      setText('');
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 429) {
        setRateLimitSec(10);
        setWarning('Slow down! Rate limit reached (max 5 messages / 10s).');
      } else if (err instanceof ApiError && err.status === 422) {
        setWarning(
          err.reason
            ? `Message blocked by moderation: ${err.reason}`
            : 'Message blocked by chat moderation.',
        );
      } else if (err instanceof ApiError) {
        setWarning(err.message);
      } else {
        setWarning('Could not send message. Please retry.');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="flex h-[520px] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/55">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2 className="text-sm font-bold text-white">Live Fan Chat</h2>
        <span className="text-[10px] font-medium text-slate-400">
          AI Moderated · 5 msgs / 10s
        </span>
      </div>

      <div
        className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3"
        aria-live="polite"
        aria-label="Fan chat messages"
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm font-semibold text-slate-300">
              Quiet stadium so far
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Kick off the banter for this match!
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const mine = user?.id === msg.userId;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
              >
                <span className="mb-0.5 text-[10px] font-medium text-slate-400">
                  {mine ? 'You' : msg.userName}
                </span>
                <div
                  className={`max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed ${
                    mine
                      ? 'bg-emerald-500/20 text-emerald-50 ring-1 ring-emerald-500/40'
                      : 'bg-slate-800/90 text-slate-100'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {warning && (
        <div
          role="alert"
          className="border-t border-amber-500/30 bg-amber-950/60 px-4 py-2 text-xs text-amber-200"
        >
          {warning}
          {rateLimitSec > 0 && (
            <strong className="ml-1 tabular-nums">({rateLimitSec}s)</strong>
          )}
        </div>
      )}

      <form
        className="flex items-center gap-2 border-t border-slate-800 bg-slate-950/70 p-3"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <input
          type="text"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={sending || rateLimitSec > 0}
          aria-label="Chat message input"
          placeholder={
            user
              ? rateLimitSec > 0
                ? `Cooldown (${rateLimitSec}s)...`
                : 'Send a message...'
              : 'Sign in to join fan chat...'
          }
          className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus-visible:border-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/50 disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={sending || rateLimitSec > 0 || (Boolean(user) && !text.trim())}
          aria-label={user ? 'Send chat message' : 'Sign in to chat'}
          className="shrink-0 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {user ? (rateLimitSec > 0 ? `${rateLimitSec}s` : 'Send') : 'Sign In'}
        </button>
      </form>
    </section>
  );
}
