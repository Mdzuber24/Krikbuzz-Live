import { useState } from 'react';
import type { ConnectionStatus, MatchScorecard } from '../lib/types';

interface ScorecardViewProps {
  scorecard: MatchScorecard | null;
  connectionStatus: ConnectionStatus;
  loading: boolean;
}

export function ScorecardView({
  scorecard,
  connectionStatus,
  loading,
}: ScorecardViewProps) {
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(
    scorecard?.currentInnings ?? 1,
  );

  if (loading && !scorecard) {
    return (
      <div className="animate-pulse space-y-4">
        <div className="h-10 rounded-xl bg-slate-800/70" />
        <div className="h-48 rounded-xl bg-slate-800/70" />
        <div className="h-36 rounded-xl bg-slate-800/70" />
      </div>
    );
  }

  if (!scorecard) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center">
        <p className="text-sm font-semibold text-slate-300">
          No scorecard available yet
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Scorecard details will populate as soon as match data loads.
        </p>
      </div>
    );
  }

  const innings = scorecard.innings[selectedInnings];

  return (
    <div className="space-y-4">
      {connectionStatus === 'offline' && (
        <div
          role="status"
          className="rounded-xl border border-amber-500/40 bg-amber-950/40 px-3.5 py-2 text-xs text-amber-200"
        >
          Offline mode — showing your last cached scorecard snapshot.
        </div>
      )}

      <div
        role="tablist"
        aria-label="Select innings scorecard"
        className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-1"
      >
        {([1, 2] as const).map((inn) => {
          const data = scorecard.innings[inn];
          const active = selectedInnings === inn;
          return (
            <button
              key={inn}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelectedInnings(inn)}
              className={`rounded-lg px-3 py-2 text-left text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                active
                  ? 'bg-emerald-500/20 text-emerald-100 ring-1 ring-emerald-500/50'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              <span className="block font-bold">
                {data.battingTeam} (Inn {inn})
              </span>
              <span className="tabular-nums text-[11px] opacity-90">
                {data.totalRuns}/{data.wickets} ({data.overs} ov) · RR{' '}
                {data.runRate.toFixed(2)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Batting Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
          <h2 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
            {innings.battingTeam} Batting
          </h2>
          <span className="text-xs font-bold tabular-nums text-white">
            {innings.totalRuns}/{innings.wickets} ({innings.overs})
          </span>
        </div>

        {innings.battingStats.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-slate-500">
            Innings has not started yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/60 text-[10px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-2">Batter</th>
                  <th className="px-2 py-2 text-right">R</th>
                  <th className="px-2 py-2 text-right">B</th>
                  <th className="px-2 py-2 text-right">4s</th>
                  <th className="px-2 py-2 text-right">6s</th>
                  <th className="px-4 py-2 text-right">SR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {innings.battingStats.map((batter) => (
                  <tr key={batter.name} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5">
                      <span className="block font-medium text-white">
                        {batter.name}
                        {!batter.out &&
                          (scorecard.currentBatters.striker === batter.name ||
                            scorecard.currentBatters.nonStriker === batter.name) && (
                            <span className="ml-1 text-emerald-400">*</span>
                          )}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {batter.out ? batter.dismissal ?? 'out' : 'not out'}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 text-right font-bold tabular-nums text-white">
                      {batter.runs}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-slate-300">
                      {batter.balls}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-slate-300">
                      {batter.fours}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-slate-300">
                      {batter.sixes}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-300">
                      {batter.strikeRate.toFixed(1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Bowling Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
        <div className="border-b border-slate-800 px-4 py-2.5">
          <h2 className="text-xs font-bold uppercase tracking-wider text-emerald-400">
            {innings.bowlingTeam} Bowling
          </h2>
        </div>

        {innings.bowlingStats.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-slate-500">
            No overs bowled yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/60 text-[10px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-2">Bowler</th>
                  <th className="px-2 py-2 text-right">O</th>
                  <th className="px-2 py-2 text-right">R</th>
                  <th className="px-2 py-2 text-right">W</th>
                  <th className="px-4 py-2 text-right">ECON</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {innings.bowlingStats.map((bowler) => (
                  <tr key={bowler.name} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5 font-medium text-white">
                      {bowler.name}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-slate-300">
                      {bowler.overs}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-slate-300">
                      {bowler.runsConceded}
                    </td>
                    <td className="px-2 py-2.5 text-right font-bold tabular-nums text-emerald-300">
                      {bowler.wickets}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-slate-300">
                      {bowler.economy.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Fall of Wickets */}
      {innings.fallOfWickets.length > 0 && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Fall of Wickets
          </h3>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {innings.fallOfWickets.map((fow) => (
              <span
                key={fow.seq}
                className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-2.5 py-1 text-[11px] text-rose-100"
              >
                <strong className="tabular-nums">
                  {fow.runs}-{fow.wicketNumber}
                </strong>{' '}
                ({fow.batter}, {fow.overs})
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
