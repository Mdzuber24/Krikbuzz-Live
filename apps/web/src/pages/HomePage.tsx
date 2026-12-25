import { useState } from 'react';
import { AskMatch } from '../components/AskMatch';
import { AuthModal } from '../components/AuthModal';
import { BallFeed } from '../components/BallFeed';
import { ErrorBanner } from '../components/ErrorBanner';
import { FanChat } from '../components/FanChat';
import { Header } from '../components/Header';
import { MobileTabBar, type MobileTab } from '../components/MobileTabBar';
import { PredictionsPanel } from '../components/PredictionsPanel';
import { ScorecardView } from '../components/ScorecardView';
import { StickyScoreboard } from '../components/StickyScoreboard';
import { useAuth } from '../hooks/useAuth';
import { useMatchSocket } from '../hooks/useMatchSocket';
import { simulateSingleBall } from '../lib/api';
import { DEFAULT_MATCH_ID } from '../lib/env';

type DesktopPrimaryTab = 'feed' | 'scorecard';
type DesktopSideTab = 'predict' | 'chat' | 'ask';

export function HomePage() {
  const matchId = DEFAULT_MATCH_ID;
  const auth = useAuth();
  const match = useMatchSocket(matchId);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');
  const [desktopPrimary, setDesktopPrimary] = useState<DesktopPrimaryTab>('feed');
  const [desktopSide, setDesktopSide] = useState<DesktopSideTab>('predict');
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const handleSimulate = async () => {
    setSimError(null);
    setSimulating(true);
    try {
      await simulateSingleBall(matchId);
    } catch (err: unknown) {
      setSimError(
        err instanceof Error ? err.message : 'Unable to simulate next ball.',
      );
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#03090c] pb-20 text-slate-100 lg:pb-8">
      <Header
        user={auth.user}
        onOpenAuth={() => setAuthModalOpen(true)}
        onLogout={auth.logout}
        onSimulateBall={auth.user?.role === 'admin' ? () => void handleSimulate() : undefined}
        simulating={simulating}
      />

      <StickyScoreboard
        scorecard={match.scorecard}
        balls={match.balls}
        connectionStatus={match.connectionStatus}
        loading={match.loading}
        wicketAlertsEnabled={match.wicketAlertsEnabled}
        onToggleWicketAlerts={() => void match.toggleWicketAlerts()}
      />

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-4 sm:px-6">
        {match.error && <ErrorBanner message={match.error} onRetry={match.retry} />}
        {simError && <ErrorBanner message={simError} />}

        {/* Mobile single-column tabbed view */}
        <div className="lg:hidden">
          {mobileTab === 'feed' && (
            <BallFeed
              balls={match.balls}
              scorecard={match.scorecard}
              summaries={match.summaries}
              loading={match.loading}
            />
          )}
          {mobileTab === 'scorecard' && (
            <ScorecardView
              scorecard={match.scorecard}
              connectionStatus={match.connectionStatus}
              loading={match.loading}
            />
          )}
          {mobileTab === 'predict' && (
            <PredictionsPanel
              matchId={matchId}
              user={auth.user}
              scorecard={match.scorecard}
              balls={match.balls}
              leaderboard={match.leaderboard}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          )}
          {mobileTab === 'chat' && (
            <FanChat
              matchId={matchId}
              user={auth.user}
              messages={match.chatMessages}
              onMessageSent={match.appendChatMessage}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          )}
          {mobileTab === 'ask' && <AskMatch matchId={matchId} />}
        </div>

        {/* Desktop two-column match centre */}
        <div className="hidden lg:grid lg:grid-cols-12 lg:gap-6">
          <div className="col-span-7 space-y-4">
            <div
              role="tablist"
              aria-label="Primary match view"
              className="inline-flex rounded-xl border border-slate-800 bg-slate-900/60 p-1"
            >
              {(
                [
                  { id: 'feed', label: 'Ball-by-Ball Feed' },
                  { id: 'scorecard', label: 'Full Scorecard' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={desktopPrimary === tab.id}
                  onClick={() => setDesktopPrimary(tab.id)}
                  className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                    desktopPrimary === tab.id
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {desktopPrimary === 'feed' ? (
              <BallFeed
                balls={match.balls}
                scorecard={match.scorecard}
                summaries={match.summaries}
                loading={match.loading}
              />
            ) : (
              <ScorecardView
                scorecard={match.scorecard}
                connectionStatus={match.connectionStatus}
                loading={match.loading}
              />
            )}
          </div>

          <aside className="col-span-5 space-y-4">
            <div className="sticky top-[128px] space-y-4">
              <div
                role="tablist"
                aria-label="Interactive match panel"
                className="grid grid-cols-3 rounded-xl border border-slate-800 bg-slate-900/60 p-1"
              >
                {(
                  [
                    { id: 'predict', label: 'Predict' },
                    { id: 'chat', label: 'Fan Chat' },
                    { id: 'ask', label: 'Ask AI' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={desktopSide === tab.id}
                    onClick={() => setDesktopSide(tab.id)}
                    className={`rounded-lg py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      desktopSide === tab.id
                        ? 'bg-emerald-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {desktopSide === 'predict' && (
                <PredictionsPanel
                  matchId={matchId}
                  user={auth.user}
                  scorecard={match.scorecard}
                  balls={match.balls}
                  leaderboard={match.leaderboard}
                  onOpenAuth={() => setAuthModalOpen(true)}
                />
              )}
              {desktopSide === 'chat' && (
                <FanChat
                  matchId={matchId}
                  user={auth.user}
                  messages={match.chatMessages}
                  onMessageSent={match.appendChatMessage}
                  onOpenAuth={() => setAuthModalOpen(true)}
                />
              )}
              {desktopSide === 'ask' && <AskMatch matchId={matchId} />}
            </div>
          </aside>
        </div>
      </main>

      <MobileTabBar activeTab={mobileTab} onChange={setMobileTab} />

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onLogin={auth.login}
        onSignup={auth.signup}
      />
    </div>
  );
}
