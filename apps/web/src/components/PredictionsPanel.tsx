import { useEffect, useMemo, useState } from 'react';
import { ApiError, submitPrediction } from '../lib/api';
import { loadUserPredictions, saveUserPredictions } from '../lib/storage';
import type {
  Ball,
  LeaderboardEntry,
  MatchScorecard,
  Prediction,
  PredictionBucket,
  User,
} from '../lib/types';

interface PredictionsPanelProps {
  matchId: string;
  user: User | null;
  scorecard: MatchScorecard | null;
  balls: Ball[];
  leaderboard: LeaderboardEntry[];
  onOpenAuth: () => void;
}

const BUCKETS: ReadonlyArray<{
  value: PredictionBucket;
  label: string;
  hint: string;
}> = [
  { value: '0-5', label: '0-5', hint: 'Tight over' },
  { value: '6-10', label: '6-10', hint: 'Steady over' },
  { value: '11+', label: '11+', hint: 'Big over' },
];

function computeLocalAward(
  pred: Prediction,
  cycleBalls: readonly Ball[],
): number | null {
  const overBalls = cycleBalls.filter(
    (b) => b.innings === pred.innings && b.overNum === pred.overNum,
  );
  const legalCount = overBalls.filter((b) => b.isLegal).length;
  if (legalCount < 6) return null;

  const runs = overBalls.reduce((sum, b) => sum + b.runsBatter + b.runsExtras, 0);
  const actualIdx = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
  const predIdx = pred.bucket === '0-5' ? 0 : pred.bucket === '6-10' ? 1 : 2;
  const dist = Math.abs(actualIdx - predIdx);
  return dist === 0 ? 10 : dist === 1 ? 3 : 0;
}

export function PredictionsPanel({
  matchId,
  user,
  scorecard,
  balls,
  leaderboard,
  onOpenAuth,
}: PredictionsPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [predictions, setPredictions] = useState<Prediction[]>([]);

  useEffect(() => {
    if (!user) {
      setPredictions([]);
      return;
    }
    setPredictions(loadUserPredictions(matchId, user.id));
  }, [matchId, user]);

  const cycleBalls = useMemo(
    () =>
      scorecard
        ? balls.filter((b) => b.cycleId === scorecard.cycleId)
        : balls,
    [balls, scorecard],
  );

  // Determine next unlocked over in the current match cycle.
  const targetOver = useMemo(() => {
    if (!scorecard) return null;
    for (const inn of [scorecard.currentInnings, 2] as const) {
      if (inn < scorecard.currentInnings) continue;
      for (let over = 1; over <= scorecard.oversLimit; over += 1) {
        const started = cycleBalls.some(
          (b) => b.innings === inn && b.overNum === over,
        );
        if (!started) {
          return { innings: inn, over };
        }
      }
    }
    return null;
  }, [scorecard, cycleBalls]);

  const currentOverStarted = useMemo(() => {
    if (!scorecard) return false;
    return cycleBalls.some(
      (b) =>
        b.innings === scorecard.currentInnings &&
        b.overNum === scorecard.currentOver,
    );
  }, [scorecard, cycleBalls]);

  const alreadyPredictedTarget = useMemo(() => {
    if (!targetOver || !scorecard) return false;
    return predictions.some(
      (p) =>
        p.cycleId === scorecard.cycleId &&
        p.innings === targetOver.innings &&
        p.overNum === targetOver.over,
    );
  }, [predictions, targetOver, scorecard]);

  const handleSubmit = async (bucket: PredictionBucket) => {
    setSelectedBucket(bucket);
    setFeedback(null);

    if (!user) {
      onOpenAuth();
      return;
    }
    if (!targetOver || !scorecard) return;

    setSubmitting(true);
    try {
      const res = await submitPrediction(matchId, {
        innings: targetOver.innings,
        over: targetOver.over,
        bucket,
      });
      const updated = [res.prediction, ...predictions.filter((p) => p.id !== res.prediction.id)];
      setPredictions(updated);
      saveUserPredictions(matchId, user.id, updated);
      setFeedback({
        type: 'success',
        text: `Locked in "${bucket}" for Inn ${targetOver.innings}, Over ${targetOver.over}.`,
      });
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setFeedback({ type: 'error', text: err.message });
      } else {
        setFeedback({ type: 'error', text: 'Failed to submit prediction.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-800 bg-slate-900/55 p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-white">Predict Next Over</h2>
            <p className="text-xs text-slate-400">
              Exact match: <strong className="text-emerald-300">+10 pts</strong> ·
              Adjacent: <strong className="text-amber-300">+3 pts</strong>
            </p>
          </div>

          {currentOverStarted && scorecard && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
              Over {scorecard.currentOver} Locked
            </span>
          )}
        </div>

        {targetOver ? (
          <div className="mt-4">
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <span className="font-semibold text-emerald-300">
                Innings {targetOver.innings} &middot; Over {targetOver.over}
              </span>
              {alreadyPredictedTarget && (
                <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                  Submitted
                </span>
              )}
            </div>

            <div
              className="grid grid-cols-3 gap-2"
              role="group"
              aria-label={`Predict runs for innings ${targetOver.innings} over ${targetOver.over}`}
            >
              {BUCKETS.map((bucket) => {
                const isSelected = selectedBucket === bucket.value;
                return (
                  <button
                    key={bucket.value}
                    type="button"
                    disabled={submitting || alreadyPredictedTarget}
                    aria-pressed={isSelected}
                    onClick={() => void handleSubmit(bucket.value)}
                    className={`rounded-xl border px-3 py-3 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-55 ${
                      isSelected
                        ? 'border-emerald-400 bg-emerald-500/20 text-white'
                        : 'border-slate-700 bg-slate-950/70 text-slate-200 hover:border-emerald-500/60 hover:bg-slate-800'
                    }`}
                  >
                    <span className="block text-base font-extrabold tabular-nums">
                      {bucket.label}
                    </span>
                    <span className="block text-[10px] text-slate-400">
                      {bucket.hint}
                    </span>
                  </button>
                );
              })}
            </div>

            {!user && (
              <p className="mt-3 text-center text-xs text-slate-400">
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="font-semibold text-emerald-400 underline hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  Sign in
                </button>{' '}
                to lock in your prediction and climb the leaderboard.
              </p>
            )}
          </div>
        ) : (
          <p className="mt-4 rounded-xl bg-slate-950/60 px-3 py-3 text-center text-xs text-slate-400">
            All overs in this match cycle have started. Next cycle opens soon.
          </p>
        )}

        {feedback && (
          <p
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
              feedback.type === 'success'
                ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-200'
                : 'border-rose-500/40 bg-rose-950/50 text-rose-200'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </section>

      {/* Past predictions */}
      {user && predictions.length > 0 && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Your Predictions
          </h3>
          <ul className="mt-2.5 space-y-2">
            {predictions.slice(0, 8).map((pred) => {
              const pts =
                pred.pointsAwarded !== null
                  ? pred.pointsAwarded
                  : scorecard && pred.cycleId === scorecard.cycleId
                    ? computeLocalAward(pred, cycleBalls)
                    : null;
              return (
                <li
                  key={pred.id}
                  className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/50 px-3 py-2 text-xs"
                >
                  <span className="text-slate-300">
                    Inn {pred.innings} · Over {pred.overNum}{' '}
                    <strong className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-white">
                      {pred.bucket}
                    </strong>
                  </span>
                  {pts === null ? (
                    <span className="text-[11px] font-medium text-slate-500">
                      Pending
                    </span>
                  ) : (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                        pts === 10
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : pts === 3
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      +{pts}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Live Leaderboard */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
            Live Leaderboard
          </h3>
          <span className="text-[10px] uppercase tracking-wider text-slate-500">
            Real-time
          </span>
        </div>

        {leaderboard.length === 0 ? (
          <p className="mt-4 text-center text-xs text-slate-500">
            No scored predictions yet. Be the first on the board!
          </p>
        ) : (
          <ol className="mt-3 space-y-2" aria-label="Match prediction leaderboard">
            {leaderboard.map((entry) => (
              <li
                key={entry.userId}
                className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${
                  entry.userId === user?.id
                    ? 'border-emerald-500/50 bg-emerald-950/35'
                    : 'border-slate-800/80 bg-slate-950/50'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold tabular-nums ${
                      entry.rank === 1
                        ? 'bg-amber-400 text-slate-950'
                        : entry.rank === 2
                          ? 'bg-slate-300 text-slate-950'
                          : entry.rank === 3
                            ? 'bg-amber-700 text-white'
                            : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {entry.rank}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-white">
                      {entry.name}
                    </p>
                    <p className="text-[10px] text-slate-400">
                      {entry.correctPredictions} exact hit
                      {entry.correctPredictions === 1 ? '' : 's'}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 font-extrabold tabular-nums text-emerald-300">
                  {entry.points} pts
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
