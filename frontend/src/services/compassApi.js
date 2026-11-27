import { api } from '../hooks/useAuth';

export function probeCompassStatus({ force = false } = {}) {
  return api.get('/compass/status', force ? { params: { force: 1 } } : undefined);
}
