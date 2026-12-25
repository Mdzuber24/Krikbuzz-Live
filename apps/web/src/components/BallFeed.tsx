import type { Ball, InningsSummary, MatchScorecard } from '../lib/types';

interface BallFeedProps {
  balls: Ball[];
  scorecard: MatchScorecard | null;
  summaries: InningsSummary[];
  loading: boolean;
}

function getRunPill(ball: Ball): { label: string; className: string } {
  if (ball.isWicket) {
    return {
      label: 'W',
      className: 'bg-rose-600 text-white border-rose-400/70',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: `WD+${ball.runsExtras}`,
      className: 'bg-cyan-900/70 text-cyan-200 border-cyan-500/40',
    };
  }
  if (ball.extraType === 'noball') {
    return {
      label: `NB+${ball.runsBatter + ball.runsExtras}`,
      className: 'bg-cyan-900/70 text-cyan-200 border-cyan-500/40',
    };
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    const tag = ball.extraType === 'bye' ? 'B' : 'LB';
    return {
      label: `${ball.runsExtras}${tag}`,
      className: 'bg-slate-800 text-slate-200 border-slate-600',
    };
  }
  if (ball.runsBatter === 6) {
    return {
      label: '6',
      className: 'bg-amber-500 text-slate-950 border-amber-300 font-extrabold',
    };
  }
  if (ball.runsBatter === 4) {
    return {
      label: '4',
      className: 'bg-emerald-500 text-slate-950 border-emerald-300 font-extrabold',
    };
  }
  return {
    label: String(ball.runsBatter),
    className:
      ball.runsBatter === 0
        ? 'bg-slate-800/80 text-slate-400 border-slate-700'
        : 'bg-slate-800 text-slate-100 border-slate-600',
  };
}

function formatOverBall(ball: Ball): string {
  return `${Math.max(0, ball.overNum - 1)}.${ball.legalBallInOver}`;
}

export function BallFeed({
  balls,
  scorecard,
  summaries,
  loading,
}: BallFeedProps) {
  const activeCycleBalls = scorecard
    ? balls.filter((b) => b.cycleId === scorecard.cycleId)
    : balls;

  const reverseBalls = activeCycleBalls.slice().reverse();
  const activeSummaries = scorecard
    ? summaries.filter(
        (s) => s.cycleId === undefined || s.cycleId === scorecard.cycleId,
      )
    : summaries;

  if (loading && reverseBalls.length === 0) {
    return (
      <div className="space-y-3" aria-label="Loading ball-by-ball feed">
        {Array.from({ length: 5 }).map((_, idx) => (
          <div
            key={idx}
            className="animate-pulse rounded-xl border border-slate-800 bg-slate-900/50 p-4"
          >
            <div className="flex items-center gap-3">
              <div className="h-7 w-12 rounded-md bg-slate-800" />
              <div className="h-4 w-44 rounded bg-slate-800" />
            </div>
            <div className="mt-3 h-3 w-full rounded bg-slate-800/70" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3" aria-live="polite" aria-label="Ball-by-ball commentary feed">
      {activeSummaries.length > 0 &&
        activeSummaries
          .slice()
          .sort((a, b) => b.innings - a.innings)
          .map((item) => (
            <article
              key={`${item.cycleId ?? 'c'}-${item.innings}`}
              className="rounded-2xl border border-emerald-500/40 bg-gradient-to-br from-emerald-950/70 to-slate-900 p-4 shadow-lg"
            >
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                  AI Innings {item.innings} Summary
                </span>
              </div>
              <p className="mt-2 text-sm font-medium text-emerald-50">
                {item.summary}
              </p>
              <ul className="mt-3 space-y-1.5 text-xs text-slate-200">
                {item.highlights.map((highlight, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span
                      aria-hidden="true"
                      className="mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                    />
                    <span>{highlight}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}

      {reverseBalls.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center">
          <p className="text-sm font-semibold text-slate-300">
            Waiting for the first delivery
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Live balls and AI commentary will appear here automatically.
          </p>
        </div>
      ) : (
        reverseBalls.map((ball) => {
          const pill = getRunPill(ball);
          return (
            <article
              key={ball.seq}
              className={`rounded-xl border p-3.5 transition ${
                ball.isWicket
                  ? 'border-rose-500/40 bg-rose-950/20'
                  : ball.runsBatter >= 4
                    ? 'border-emerald-700/40 bg-emerald-950/15'
                    : 'border-slate-800/80 bg-slate-900/55'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="inline-flex shrink-0 items-center rounded-md bg-slate-800 px-2 py-0.5 text-xs font-bold tabular-nums text-slate-200">
                    {formatOverBall(ball)}
                  </span>
                  <span className="truncate text-xs font-medium text-slate-300">
                    <strong className="text-white">{ball.bowler}</strong> to{' '}
                    <strong className="text-white">{ball.striker}</strong>
                  </span>
                </div>
                <span
                  className={`inline-flex min-w-[28px] shrink-0 items-center justify-center rounded-full border px-2 py-0.5 text-xs font-bold tabular-nums ${pill.className}`}
                >
                  {pill.label}
                </span>
              </div>

              <div className="mt-2">
                {ball.commentary ? (
                  <p className="text-sm leading-relaxed text-slate-200">
                    {ball.commentary}
                  </p>
                ) : (
                  <div
                    className="commentary-shimmer h-4 w-4/5 rounded"
                    aria-label="Generating live AI commentary"
                  />
                )}
              </div>

              <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                <span>
                  Inn {ball.innings} &middot; Seq #{ball.seq}
                </span>
                {ball.isWicket && ball.wicketType && (
                  <span className="font-semibold uppercase text-rose-300">
                    {ball.wicketType}
                  </span>
                )}
              </div>
            </article>
          );
        })
      )}
    </div>
  );
}
