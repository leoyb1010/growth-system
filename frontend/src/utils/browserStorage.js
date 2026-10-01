// Storage may throw in privacy modes, embedded contexts or when the quota is full.
// Authentication state in memory must continue to work when persistence is unavailable.
export function readStored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function writeStored(key, value) {
  try { localStorage.setItem(key, value); } catch { /* in-memory session remains usable */ }
}
export function removeStored(key) {
  try { localStorage.removeItem(key); } catch { /* logout must still clear memory */ }
}
