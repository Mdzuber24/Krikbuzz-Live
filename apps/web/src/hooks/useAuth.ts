import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchMe, login as apiLogin, signup as apiSignup } from '../lib/api';
import {
  clearAuth,
  getStoredToken,
  getStoredUser,
  saveAuth,
} from '../lib/storage';
import type { User } from '../lib/types';

export interface UseAuthResult {
  user: User | null;
  token: string | null;
  initializing: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
}

export function useAuth(): UseAuthResult {
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [user, setUser] = useState<User | null>(() => getStoredUser());
  const [initializing, setInitializing] = useState<boolean>(() =>
    Boolean(getStoredToken()),
  );

  useEffect(() => {
    const existingToken = getStoredToken();
    if (!existingToken) {
      setInitializing(false);
      return;
    }

    const controller = new AbortController();
    fetchMe(controller.signal)
      .then((res) => {
        setUser(res.user);
        saveAuth(existingToken, res.user);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (err instanceof ApiError && err.status === 401) {
          clearAuth();
          setToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        setInitializing(false);
      });

    return () => controller.abort();
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiLogin({ email, password });
    saveAuth(res.token, res.user);
    setToken(res.token);
    setUser(res.user);
  }, []);

  const signup = useCallback(
    async (name: string, email: string, password: string) => {
      const res = await apiSignup({ name, email, password });
      saveAuth(res.token, res.user);
      setToken(res.token);
      setUser(res.user);
    },
    [],
  );

  const logout = useCallback(() => {
    clearAuth();
    setToken(null);
    setUser(null);
  }, []);

  return { user, token, initializing, login, signup, logout };
}
