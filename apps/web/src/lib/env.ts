export function toWsUrl(apiUrl: string): string {
  const trimmed = apiUrl.trim().replace(/\/+$/, '');
  if (/^https:\/\//i.test(trimmed)) {
    return `wss://${trimmed.slice('https://'.length)}`;
  }
  if (/^http:\/\//i.test(trimmed)) {
    return `ws://${trimmed.slice('http://'.length)}`;
  }
  return trimmed;
}

export const API_URL: string =
  import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, '') ??
  'http://localhost:4000';

export const WS_URL: string = toWsUrl(API_URL);

export const DEFAULT_MATCH_ID = 'demo';
