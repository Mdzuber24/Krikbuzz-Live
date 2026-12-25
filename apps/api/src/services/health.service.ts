export interface HealthResponse {
  status: 'ok';
}

export function getHealthStatus(): HealthResponse {
  return { status: 'ok' };
}
