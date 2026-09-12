const ORIGINS = new Set(['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:58941', 'http://127.0.0.1:58941']);
function excludedAuditArea(url) {
  const frozen = value => /^(?:private[-_]?domain|private(?:[-_]|$)|high[-_]?intent|archiv|私域|高意向|归档)/i.test(value);
  const pathname = decodeURIComponent(url.pathname);
  const segments = pathname.split('/').filter(Boolean);
  // Vite serves cache files through /@fs/private/tmp on macOS. Inspect business
  // routes and source/asset names, not unrelated filesystem directory names.
  if (pathname.startsWith('/api/') ? segments.slice(1).some(frozen) : frozen(segments[0] || '') || frozen(segments.at(-1) || '')) return true;
  for (const [key, value] of url.searchParams) {
    if (/^(?:resource|table|table_name|module|section|tab|view|status)$/i.test(key) && frozen(value)) return true;
    if (/archiv/i.test(key) && !['', '0', 'false'].includes(value.toLowerCase())) return true;
  }
  return false;
}
function allowedReadOnlyRequest(raw, method) {
  try {
    const url = new URL(raw);
    if (url.username || url.password || !ORIGINS.has(url.origin) || excludedAuditArea(url)) return false;
    return ['GET', 'HEAD', 'OPTIONS'].includes(method)
      || (method === 'POST' && url.pathname === '/api/dashboard/forecast');
  } catch { return false; }
}
function probePageUrl(route) {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) throw new Error('Probe route must be a local application path');
  const url = new URL(route, 'http://localhost:3000');
  if (url.origin !== 'http://localhost:3000' || url.username || url.password) throw new Error('Probe navigation outside isolation is forbidden');
  if (excludedAuditArea(url)) throw new Error('Probe navigation into a frozen audit area is forbidden');
  return url.href;
}
function probeBaseOrigin(raw) {
  const url = new URL(raw);
  if (!['http://localhost:3000','http://127.0.0.1:3000'].includes(url.origin) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Audit base must be the isolated port 3000 origin');
  return url.origin;
}
function requestSummary(raw, method) {
  try { const url = new URL(raw); return { origin: url.origin, path: url.pathname.split('/').slice(0, 4).join('/'), method }; }
  catch { return { origin: 'invalid', method }; }
}
function assertProbeClean(traffic) {
  if (!traffic || !Array.isArray(traffic.blocked) || !Array.isArray(traffic.console) || !Array.isArray(traffic.pageErrors)) throw new Error('Missing probe evidence');
  if (traffic.blocked.length || traffic.console.length || traffic.pageErrors.length) throw new Error(`Probe issues: blocked=${traffic.blocked.length}, console=${traffic.console.length}, pageErrors=${traffic.pageErrors.length}`);
}
module.exports = { allowedReadOnlyRequest, probePageUrl, probeBaseOrigin, requestSummary, assertProbeClean };
