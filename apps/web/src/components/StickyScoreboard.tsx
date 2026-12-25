import type { Ball, ConnectionStatus, MatchScorecard } from '../lib/types';

interface StickyScoreboardProps {
  scorecard: MatchScorecard | null;
  balls: Ball[];
  connectionStatus: ConnectionStatus;
  loading: boolean;
  wicketAlertsEnabled: boolean;
  onToggleWicketAlerts: () => void;
}

const statusMeta: Record<
  ConnectionStatus,
  { label: string; badge: string; dot: string }
> = {
  live: {
    label: 'LIVE',
    badge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    dot: 'bg-emerald-400 animate-pulse',
  },
  connecting: {
    label: 'CONNECTING',
    badge: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    dot: 'bg-sky-400 animate-pulse',
  },
  reconnecting: {
    label: 'RECONNECTING',
    badge: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    dot: 'bg-amber-400 animate-pulse',
  },
  offline: {
    label: 'OFFLINE',
    badge: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    dot: 'bg-rose-400',
  },
};

function getBallBadge(ball: Ball): { label: string; className: string; aria: string } {
  if (ball.isWicket) {
    return {
      label: 'W',
      className: 'bg-rose-600 text-white border-rose-400',
      aria: 'Wicket',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: 'Wd',
      className: 'bg-cyan-900/80 text-cyan-200 border-cyan-500/50',
      aria: `Wide, ${ball.runsExtras} extra`,
    };
  }
  if (ball.extraType === 'noball') {
    return {
      label: 'Nb',
      className: 'bg-cyan-900/80 text-cyan-200 border-cyan-500/50',
      aria: `No-ball, ${ball.runsBatter + ball.runsExtras} runs`,
    };
  }
  if (ball.runsBatter === 6) {
    return {
      label: '6',
      className: 'bg-amber-500 text-slate-950 border-amber-300 font-extrabold',
      aria: 'Six runs',
    };
  }
  if (ball.runsBatter === 4) {
    return {
      label: '4',
      className: 'bg-emerald-500 text-slate-950 border-emerald-300 font-extrabold',
      aria: 'Four runs',
    };
  }
  const total = ball.runsBatter + ball.runsExtras;
  return {
    label: total === 0 ? '0' : String(total),
    className:
      total === 0
        ? 'bg-slate-800 text-slate-400 border-slate-700'
        : 'bg-slate-800 text-slate-100 border-slate-600',
    aria: `${total} run${total === 1 ? '' : 's'}`,
  };
}

export function StickyScoreboard({
  scorecard,
  balls,
  connectionStatus,
  loading,
  wicketAlertsEnabled,
  onToggleWicketAlerts,
}: StickyScoreboardProps) {
  const status = statusMeta[connectionStatus];
  const cycleBalls = scorecard
    ? balls.filter((b) => b.cycleId === scorecard.cycleId)
    : balls;
  const lastSix = cycleBalls.slice(-6);

  const battingTeam = scorecard
    ? scorecard.currentInnings === 1
      ? scorecard.teamA
      : scorecard.teamB
    : '';
  const bowlingTeam = scorecard
    ? scorecard.currentInnings === 1
      ? scorecard.teamB
      : scorecard.teamA
    : '';

  return (
    <section
      aria-label="Live match scoreboard"
      aria-live="polite"
      className="sticky top-0 z-30 border-b border-emerald-900/60 bg-slate-950/95 backdrop-blur-md"
    >
      <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6">
        {loading && !scorecard ? (
          <div className="animate-pulse space-y-2">
            <div className="h-4 w-44 rounded bg-slate-800" />
            <div className="h-8 w-56 rounded bg-slate-800" />
          </div>
        ) : scorecard ? (
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span className="font-semibold text-slate-200">
                  {scorecard.teamA} vs {scorecard.teamB}
                </span>
                <span aria-hidden="true">&middot;</span>
                <span>
                  Inn {scorecard.currentInnings} &middot; {scorecard.oversLimit} ov
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider ${status.badge}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                  {status.label}
                </span>
              </div>

              <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="text-sm font-semibold uppercase tracking-wide text-emerald-400">
                  {battingTeam}
                </span>
                <span className="text-2xl font-extrabold tabular-nums tracking-tight text-white sm:text-3xl">
                  {scorecard.totalRuns}/{scorecard.wickets}
                </span>
                <span className="text-sm font-medium tabular-nums text-slate-300">
                  ({scorecard.overs} ov)
                </span>
                <span className="text-xs font-medium tabular-nums text-slate-400">
                  CRR <strong className="text-slate-200">{scorecard.runRate.toFixed(2)}</strong>
                </span>
                {scorecard.target !== null && (
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-300">
                    Target {scorecard.target}
                    {scorecard.requiredRuns !== null
                      ? ` · Need ${scorecard.requiredRuns}`
                      : ''}
                  </span>
                )}
              </div>

              <p className="mt-0.5 text-[11px] text-slate-400">
                vs {bowlingTeam}
                {scorecard.result ? ` · ${scorecard.result}` : ''}
                {scorecard.currentBatters.striker
                  ? ` · ${scorecard.currentBatters.striker}*`
                  : ''}
                {scorecard.currentBowler ? ` · ${scorecard.currentBowler}` : ''}
              </p>
            </div>

            <div className="flex items-center justify-between gap-3 sm:flex-col sm:items-end sm:gap-2">
              <div
                className="flex items-center gap-1.5"
                aria-label="Last 6 deliveries"
              >
                <span className="mr-0.5 hidden text-[10px] font-semibold uppercase tracking-wider text-slate-500 md:inline">
                  Last 6
                </span>
                {lastSix.length === 0 ? (
                  <span className="text-xs text-slate-500">No balls yet</span>
                ) : (
                  lastSix.map((ball) => {
                    const badge = getBallBadge(ball);
                    return (
                      <span
                        key={ball.seq}
                        aria-label={badge.aria}
                        title={badge.aria}
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-full border text-[11px] font-bold tabular-nums ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    );
                  })
                )}
              </div>

              <button
                type="button"
                aria-pressed={wicketAlertsEnabled}
                aria-label={
                  wicketAlertsEnabled
                    ? 'Disable wicket push alerts'
                    : 'Enable wicket push alerts'
                }
                onClick={onToggleWicketAlerts}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                  wicketAlertsEnabled
                    ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                }`}
              >
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill={wicketAlertsEnabled ? 'currentColor' : 'none'}
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path
                    d="M15 17h5l-1.4-1.4A2 2 0 0 1 18 14.2V11a6 6 0 1 0-12 0v3.2a2 2 0 0 1-.6 1.4L4 17h5m6 0a3 3 0 1 1-6 0h6Z"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>{wicketAlertsEnabled ? 'Wicket Alerts On' : 'Alerts'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between text-sm text-slate-400">
            <span>Waiting for live match data...</span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider ${status.badge}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
              {status.label}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
