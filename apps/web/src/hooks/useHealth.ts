import { useEffect, useState } from 'react';
import { fetchHealth } from '../lib/api';

export type ApiConnectionState = 'checking' | 'online' | 'offline';

export function useHealth(): ApiConnectionState {
  const [state, setState] = useState<ApiConnectionState>('checking');

  useEffect(() => {
    const controller = new AbortController();

    fetchHealth(controller.signal)
      .then((res) => {
        setState(res.status === 'ok' ? 'online' : 'offline');
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState('offline');
      });

    return () => controller.abort();
  }, []);

  return state;
}
