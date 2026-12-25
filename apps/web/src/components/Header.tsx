import type { User } from '../lib/types';

interface HeaderProps {
  user: User | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  onSimulateBall?: () => void;
  simulating?: boolean;
}

export function Header({
  user,
  onOpenAuth,
  onLogout,
  onSimulateBall,
  simulating = false,
}: HeaderProps) {
  return (
    <header className="border-b border-emerald-950/70 bg-slate-950/95">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500 text-xs font-extrabold text-slate-950 shadow-sm shadow-emerald-500/30"
          >
            KB
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-base font-bold tracking-tight text-white sm:text-lg">
              Krikbuzz <span className="text-emerald-400">Live</span>
            </h1>
            <p className="hidden text-[11px] text-slate-400 sm:block">
              Real-time Match Centre
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {user?.role === 'admin' && onSimulateBall && (
            <button
              type="button"
              disabled={simulating}
              onClick={onSimulateBall}
              aria-label="Simulate next ball"
              className="rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-50"
            >
              {simulating ? '...' : '+1 Ball'}
            </button>
          )}

          {user ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-700/60 bg-emerald-950/60 px-2.5 py-1 text-xs font-medium text-emerald-200">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/25 text-[10px] font-bold text-emerald-300">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="max-w-[92px] truncate sm:max-w-[140px]">
                  {user.name}
                </span>
                {user.role === 'admin' && (
                  <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[9px] font-bold uppercase text-amber-300">
                    Admin
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={onLogout}
                className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                Logout
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              Sign In
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
