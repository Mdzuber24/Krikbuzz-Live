import type { WsEvent } from '../ws/hub.js';

export type RealtimePublisher = (
  matchId: string,
  event: WsEvent,
) => Promise<void>;

let activePublisher: RealtimePublisher | null = null;

export function setRealtimePublisher(
  publisher: RealtimePublisher | null,
): void {
  activePublisher = publisher;
}

export async function publishRealtimeEvent(
  matchId: string,
  event: WsEvent,
): Promise<void> {
  if (!activePublisher) return;
  await activePublisher(matchId, event);
}
