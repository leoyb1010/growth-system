/* Bounded, read-only isolation checks. Never point this script at production.
 * node scripts/ui-upgrade-stress.js api [label]
 * node scripts/ui-upgrade-stress.js browser [baseline|upgraded]
 * node scripts/ui-upgrade-stress.js compare --base-build DIR --candidate-build DIR
 * Browser mode requires a gzip-enabled production preview at :3000 (not Vite dev).
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { allowedReadOnlyRequest } = require('./lib/audit-browser-policy');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const API_PATHS = ['/health', '/api/changelog', '/api/aso/products', '/api/cps/channels',
  '/api/dashboard', '/api/cps/metrics?page=1&pageSize=20', '/api/aso/daily-metrics?page=1&pageSize=20'];
const ROUTES = ['/login', '/aso', '/cps'];
async function preview(build, action) {
  const root = fs.realpathSync(build);
  assert.ok(root.startsWith('/private/tmp/'), 'Only isolated preview builds are allowed');
  assert.ok(fs.existsSync(path.join(root, 'index.html')), 'Missing build/index.html');
  const mime = { '.html':'text/html; charset=utf-8', '.js':'application/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2', '.json':'application/json' };
  const server = http.createServer((req, res) => {
    if (!['GET','HEAD'].includes(req.method)) { res.writeHead(405); return res.end(); }
    const url = new URL(req.url, 'http://localhost:3000');
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      const upstream = http.request({ hostname:'localhost', port:58941, path:url.pathname+url.search, method:req.method,
        headers:{ ...req.headers, host:'localhost:58941' }, timeout:3000 }, response => {
        res.writeHead(response.statusCode, response.headers); response.pipe(res);
      });
      upstream.on('timeout',()=>upstream.destroy(new Error('Isolated proxy timeout')));
      upstream.on('error',()=>{ if(!res.headersSent)res.writeHead(502);res.end(); });
      upstream.end(); return;
    }
    try {
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      let file = path.resolve(root, relative);
      if (!file.startsWith(root + path.sep) && file !== root) { res.writeHead(403); return res.end(); }
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        if (path.extname(file)) { res.writeHead(404); return res.end(); }
        file = path.join(root,'index.html');
      }
      assert.ok(fs.realpathSync(file).startsWith(root + path.sep), 'Symlink outside build');
      const body = fs.readFileSync(file), gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      const wire = gzip ? zlib.gzipSync(body) : body;
      res.writeHead(200, { 'Content-Type':mime[path.extname(file)] || 'application/octet-stream', 'Content-Length':wire.length,
        'Cache-Control':path.extname(file)==='.html'?'no-store':'public, max-age=3600', 'Vary':'Accept-Encoding', ...(gzip?{'Content-Encoding':'gzip'}:{}) });
      res.end(req.method==='HEAD'?undefined:wire);
    } catch { res.writeHead(500); res.end(); }
  });
  await new Promise((resolve,reject)=>{ server.once('error',reject); server.listen(3000,'127.0.0.1',resolve); });
  try { return await action(); }
  finally { await new Promise(resolve=>{ server.close(resolve); server.closeAllConnections(); }); }
}
function safeUrl(value) {
  const url = new URL(value);
  assert.equal(url.protocol, 'http:', 'HTTP isolation only');
  assert.equal(url.hostname, 'localhost', 'Only literal localhost is permitted');
  assert.ok(['3000', '58941'].includes(url.port), 'Production and other ports are forbidden');
  assert.ok(!url.username && !url.password, 'Credentials in URL are forbidden');
  assert.ok(allowedReadOnlyRequest(url.href, 'GET'), 'Frozen audit areas are forbidden');
  return url;
}
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] * 100) / 100;
}
function summarize(rows) {
  return { samples: rows.length, errors: rows.filter(r => !r.ok).length,
    errorRate: rows.length ? rows.filter(r => !r.ok).length / rows.length : 0,
    p50ms: percentile(rows.map(r => r.ms), .5), p95ms: percentile(rows.map(r => r.ms), .95) };
}
function stopReason(rows, start, resource) {
  if (Date.now() - start > 60000) return '60 second run cap';
  if (resource.free < 1024 ** 3) return 'Less than 1 GiB free memory';
  if (resource.idle < .25) return 'Less than 25% CPU idle headroom';
  if (rows.filter(r => !r.ok).length >= 2 && summarize(rows).errorRate >= .1) return 'Error threshold reached';
  if (rows.length >= 8 && percentile(rows.map(r => r.ms), .95) > 1500) return 'p95 exceeded 1500ms';
  return null;
}
async function resources() {
  const before = os.cpus(); await sleep(300); const after = os.cpus();
  let idle = 0, total = 0;
  after.forEach((c, i) => { for (const key of Object.keys(c.times)) total += c.times[key] - before[i].times[key]; idle += c.times.idle - before[i].times.idle; });
  return { free: os.freemem(), idle: total ? idle / total : 1 };
}
// Raw HTTP counts actual compressed response body bytes; redirects never followed.
function get(value, headers = {}) {
  const url = safeUrl(value);
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const req = http.get(url, { headers: { 'Accept-Encoding': 'gzip', ...headers } }, res => {
      const chunks = []; let length = 0;
      res.on('data', chunk => { length += chunk.length; if (length > 8 * 1024 ** 2) req.destroy(new Error('Response exceeds 8MiB')); else chunks.push(chunk); });
      res.on('end', () => { try {
        const wire = Buffer.concat(chunks), encoding = res.headers['content-encoding'];
        const decoded = encoding === 'gzip' ? zlib.gunzipSync(wire) : encoding === 'br' ? zlib.brotliDecompressSync(wire) : wire;
        resolve({ status: res.statusCode, ok: res.statusCode === 200, ms: performance.now() - started, bytes: length, encoding: encoding || 'identity', body: decoded.toString() });
      } catch (e) { reject(e); } });
      res.on('error', reject);
    });
    req.setTimeout(3000, () => req.destroy(new Error('3 second request timeout')));
    req.on('error', reject);
  });
}
async function auth() {
  require('dotenv').config({ path: '/private/tmp/growth-verify/verify.env', override: true });
  assert.equal(process.env.DB_STORAGE, '/private/tmp/growth-verify/verify.sqlite');
  assert.equal(process.env.AUDIT_MODE, '1');
  const { User, sequelize } = require('../src/models');
  try {
    const user = await User.findOne({ where: { username: 'yuanbo', status: 'active' } });
    assert.ok(user, 'Isolation admin must exist');
    const u = { id: user.id, username: user.username, name: user.name, role: user.role, dept_id: user.dept_id, token_version: user.token_version || 0 };
    return { user: u, token: require('../src/utils/jwt').generateToken(u) };
  } finally { await sequelize.close(); }
}
async function runApi(token, { readResource = resources, determineStop = stopReason, readRequest = get, wait = sleep } = {}) {
  const rows = [], stages = [], start = Date.now(); let stopped = null;
  for (const concurrency of [1, 2, 4]) {
    const resource = await readResource(); stopped = determineStop(rows, start, resource); if (stopped) break;
    let next = 0; const current = [];
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (;;) {
        if (stopped || next >= concurrency * 8) return;
        if (Date.now() - start >= 60000) { stopped = '60 second run cap'; return; }
        const index = next++, route = API_PATHS[index % API_PATHS.length]; const begin = performance.now();
        try {
          const r = await readRequest('http://localhost:58941' + route, { Authorization: `Bearer ${token}` });
          let logical = false; try { const parsed = JSON.parse(r.body); logical = parsed.code === undefined || parsed.code === 0; } catch {}
          current.push({ route, status: r.status, ok: r.ok && logical, ms: r.ms, bytes: r.bytes });
        } catch (e) { current.push({ route, ok: false, ms: performance.now() - begin, error: e.message }); }
        const sampledStop = determineStop([...rows, ...current], start, await readResource());
        // A later worker's healthy sample must never erase another worker's stop decision.
        stopped = latchStop(stopped, sampledStop);
        await wait(250); // each worker <= 4 req/s, resource sampling adds another 300ms
      }
    }));
    rows.push(...current); stages.push({ concurrency, ...summarize(current), headroomBefore: resource,
      byRoute:API_PATHS.map(route=>({route,...summarize(current.filter(row=>row.route===route))})) });
  }
  return { kind: 'bounded GET', stages, ...summarize(rows), stopped, rows,
    byRoute:API_PATHS.map(route=>({route,...summarize(rows.filter(row=>row.route===route))})),
    limits: 'Seven allowlisted GET routes include dashboard and bounded 20-row CPS/ASO lists; concurrency 1/2/4, <=56 requests, 3s/request, 60s total. Low sample counts make p95 directional. No response business data retained. Not a production capacity or write-load claim.' };
}
async function runBrowser(credentials) {
  const diagnostic=process.env.UI_STRESS_DIAGNOSTIC || '';
  const freshBrowserPerPair=process.env.UI_STRESS_FRESH_BROWSER==='1';
  const scenario=process.env.UI_STRESS_RETURNING==='1'?'returning-user':'first-entry';
  const appVersion=process.env.UI_STRESS_APP_VERSION || '';
  if(scenario==='returning-user')assert.match(appVersion,/^\d+\.\d+\.\d+$/,'Exact measured app version required for returning-user state');
  const routes=process.env.UI_STRESS_ROUTES?process.env.UI_STRESS_ROUTES.split(','):diagnostic?['/aso','/cps']:ROUTES;
  assert.ok(routes.length&&routes.every(r=>ROUTES.includes(r)),'Unknown performance route');
  const root = await get('http://localhost:3000/');
  const buildFingerprint=crypto.createHash('sha256').update(root.body).digest('hex');
  assert.ok(!root.body.includes('/@vite/client'), 'Use production preview; dev-module payload is not comparable');
  const assets = [...new Set([...root.body.matchAll(/(?:src|href)="(\/assets\/[^"?]+\.(?:js|css))"/g)].map(m => m[1]))];
  assert.ok(assets.length, 'No compiled assets found');
  const transfer = [];
  for (const asset of assets) {
    const r = await get('http://localhost:3000' + asset); assert.ok(r.ok, asset);
    assert.equal(r.encoding, 'gzip', 'Preview must send gzip, not an estimated disk-to-wire ratio');
    transfer.push({ asset, compressedBodyBytes: r.bytes, encoding: r.encoding });
  }
  const puppeteer = require('puppeteer'); const { automationLaunchOptions } = require('../src/utils/puppeteerRuntime');
  let browser; const rows = [];
  const resumedFrom=process.env.UI_STRESS_RESUME || null;
  if(resumedFrom){
    assert.ok(fs.realpathSync(resumedFrom).startsWith('/private/tmp/growth-ui1950-proof/'),'Resume only isolated stress evidence');
    const prior=JSON.parse(fs.readFileSync(resumedFrom,'utf8'));assert.equal(prior.diagnostic,diagnostic);
    assert.equal(prior.buildFingerprint,buildFingerprint,'Cannot resume samples from another build');
    assert.equal(prior.scenario,scenario,'Cannot resume a different user entry state');
    rows.push(...prior.rows);
  }
  const closeOnSignal = () => { if (browser) void browser.close(); };
  process.once('SIGINT', closeOnSignal); process.once('SIGTERM', closeOnSignal);
  const lifetime = setTimeout(closeOnSignal, 90000);
  try {
    if(!freshBrowserPerPair)browser = await puppeteer.launch(await automationLaunchOptions(puppeteer, { headless: 'new' }));
    for (const route of routes) for (const sample of [1, 2, 3]) {
      if(['cold','warm'].every(cache=>rows.some(r=>r.route===route&&r.sample===sample&&r.cache===cache)))continue;
      const headroom = await resources();
      assert.ok(headroom.free >= 1024 ** 3 && headroom.idle >= .25, `Insufficient host headroom: free=${headroom.free} bytes, CPU idle=${headroom.idle}`);
      if(!browser)browser=await puppeteer.launch(await automationLaunchOptions(puppeteer,{headless:'new'}));
      const context = await browser.createBrowserContext(); const page = await context.newPage();
      let blockedRequests = [];
      await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
      if(process.env.UI_STRESS_REDUCED==='1'||diagnostic==='reduce') await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
      await page.setRequestInterception(true);
      page.on('request', req => { try {
        if (req.url().startsWith('data:')) return req.continue();
        safeUrl(req.url());
        if (!['GET','HEAD'].includes(req.method())) { blockedRequests.push({method:req.method(),path:new URL(req.url()).pathname}); return req.abort(); }
        return req.continue();
      } catch { blockedRequests.push({method:req.method(),origin:new URL(req.url()).origin}); return req.abort(); } });
      // Exactly one registration per page; each new document resets its own observers.
      await page.evaluateOnNewDocument(({ token, user, diagnostic, scenario, appVersion }) => {
        if (!location.pathname.startsWith('/login')) { localStorage.setItem('token', token); localStorage.setItem('user', JSON.stringify(user)); }
        if(scenario==='returning-user') {
          localStorage.setItem('leobms_changelog_read',appVersion);
          localStorage.setItem(`${user.id}:leobms_reminder_dismissed`,new Date().toLocaleDateString('sv'));
          sessionStorage.setItem('leobms.onboardSnoozed','1');
        }
        window.__perf = { cls: 0, longMs: 0, lcp: 0 };
        if(location.pathname==='/cps'){
          const readyObserver=new MutationObserver(()=>{
            const pane=document.querySelector('.ant-tabs-tabpane-active'),band=pane?.querySelector('.metric-band[aria-label="核心指标"]');
            if(!band||pane.querySelector('.ant-spin-spinning,.ant-spin-blur'))return;
            const labels=[...band.querySelectorAll('.mb-label')].map(e=>e.textContent.trim());
            if(!['本期实收','有效签约','退款率','开放预警'].every(label=>labels.includes(label)))return;
            window.__perf.dataReadyMs=performance.now();readyObserver.disconnect();
            requestAnimationFrame(()=>requestAnimationFrame(()=>{
              window.__perf.dataPaintMs=performance.now();window.__perf.readyToPaintMs=window.__perf.dataPaintMs-window.__perf.dataReadyMs;
            }));
          });
          readyObserver.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
        }
        new PerformanceObserver(list => list.getEntries().forEach(e => { if (!e.hadRecentInput) window.__perf.cls += e.value; })).observe({ type: 'layout-shift', buffered: true });
        new PerformanceObserver(list => list.getEntries().forEach(e => { window.__perf.longMs += e.duration; })).observe({ type: 'longtask', buffered: true });
        new PerformanceObserver(list => list.getEntries().forEach(e => { window.__perf.lcp = e.startTime;
          const ancestors=[];let parent=e.element?.parentElement;for(let i=0;parent&&i<6;i++,parent=parent.parentElement)ancestors.push({tag:parent.tagName,className:typeof parent.className==='string'?parent.className:''});
          window.__perf.lcpElement={tag:e.element?.tagName,id:e.element?.id || '',className:typeof e.element?.className==='string'?e.element.className:'',size:e.size,ancestors,
            inMain:!!e.element?.closest('main'),inModal:!!e.element?.closest('.ant-modal')};
        })).observe({ type: 'largest-contentful-paint', buffered: true });
        if(['no-tab','no-modal','modal-no-fade'].includes(diagnostic)) document.addEventListener('DOMContentLoaded',()=>{
          const style=document.createElement('style');style.dataset.perfDiagnostic=diagnostic;
          style.textContent=diagnostic==='no-tab'?'.ui-refined .ui-tabs .ant-tabs-tabpane-active { animation: none !important; }':'.ui-refined.ui-modal .ant-zoom-enter, .ui-refined.ui-modal .ant-zoom-appear { animation: none !important; opacity: 1 !important; transform: none !important; }';
          if(diagnostic==='modal-no-fade')style.textContent='@keyframes perfModalVisibleIn { from { opacity: 1; transform: translateY(4px) scale(.985); } to { opacity: 1; transform: none; } } .ui-refined.ui-modal .ant-zoom-enter, .ui-refined.ui-modal .ant-zoom-appear { opacity: 1 !important; animation-name: perfModalVisibleIn !important; }';
          document.head.appendChild(style);
        },{once:true});
      }, {...credentials,diagnostic,scenario,appVersion});
      for (const cache of ['cold','warm']) {
        blockedRequests = [];
        const issues = []; const onError = e => issues.push(String(e.message)); const onConsole = m => { if (['warning','warn','error'].includes(m.type())) issues.push(m.text()); };
        page.on('pageerror', onError); page.on('console', onConsole);
        const start = performance.now();
        await page.goto('http://localhost:3000' + route, { waitUntil: 'networkidle0', timeout: 15000 }); await sleep(500);
        const identity = await page.evaluate(route => ({
          route:location.pathname,
          shell:!!document.querySelector('.app-shell'),
          heading:document.querySelector('h1.page-title')?.textContent.trim() || '',
          activePaneTextLength:document.querySelector('.ant-tabs-tabpane-active')?.textContent.trim().length || 0,
          loginForm:!!document.querySelector('form input[type="password"]') && !!document.querySelector('form input#username'),
          modalVisibility:[...document.querySelectorAll('.ant-modal')].filter(e=>e.getClientRects().length).map(e=>{
            const title=e.querySelector('.ant-modal-title')?.textContent || '';
            return {kind:/更新/.test(title)?'changelog':/通知邮箱/.test(title)?'onboarding':/提醒/.test(title)?'reminder':'other',
              opacity:getComputedStyle(e).opacity,visibility:getComputedStyle(e).visibility,transform:getComputedStyle(e).transform};
          }),
        }),route);
        assert.equal(identity.route,route, `Wrong page loaded: ${JSON.stringify(identity)}`);
        if(route==='/login') assert.ok(identity.loginForm&&!identity.shell, `Login form missing: ${JSON.stringify(identity)}`);
        else {
          assert.ok(identity.shell, 'Authenticated shell missing');
          assert.ok(identity.heading.includes(route==='/aso'?'ASO 优化':'连包投流'), `Wrong content: ${JSON.stringify(identity)}`);
          assert.ok(identity.activePaneTextLength>40, `Active dashboard not mounted: ${JSON.stringify(identity)}`);
          if(scenario==='returning-user')assert.equal(identity.modalVisibility.length,0,'Returning-user state unexpectedly opened a modal');
        }
        const metrics = await page.evaluate(() => ({ ...window.__perf, nodes: document.getElementsByTagName('*').length,
          domContentLoadedMs: performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd,
          jsEncodedBodyBytes: performance.getEntriesByType('resource').filter(e => /\.js(?:\?|$)/.test(e.name)).reduce((sum,e) => sum + e.encodedBodySize, 0),
          jsTransferBytes: performance.getEntriesByType('resource').filter(e => /\.js(?:\?|$)/.test(e.name)).reduce((sum,e) => sum + e.transferSize, 0),
          subtitle: (()=>{const e=document.querySelector('.page-subtitle');if(!e)return null;const s=getComputedStyle(e),r=e.getBoundingClientRect();return {width:r.width,height:r.height,fontSize:s.fontSize,lineHeight:s.lineHeight,textLength:e.textContent.length};})() }));
        if(scenario==='returning-user'&&route!=='/login')assert.ok(metrics.lcpElement?.inMain&&!metrics.lcpElement?.inModal,'LCP must belong to real main content, not onboarding or update modal');
        if(route==='/cps')assert.ok(Number.isFinite(metrics.dataReadyMs)&&Number.isFinite(metrics.dataPaintMs),'CPS data-ready and two-frame paint evidence missing');
        rows.push({ route, cache, sample, settledMs: performance.now() - start, ...metrics, identity, blockedRequests:[...blockedRequests], issues });
        console.log(`${route} ${cache} #${sample}: identity OK; console=${issues.length}; blocked=${blockedRequests.length}`);
        page.off('pageerror', onError); page.off('console', onConsole);
      }
      await context.close();
      if(freshBrowserPerPair){await browser.close();browser=null;await sleep(300);}
    }
  } catch (e) {
    const dir=process.env.UI_STRESS_OUT || '/private/tmp/growth-ui1950-proof';fs.mkdirSync(dir,{recursive:true});
    const partial=path.join(dir,`stress-partial-${diagnostic||'normal'}-${Date.now()}.json`);
    fs.writeFileSync(partial,JSON.stringify({at:new Date().toISOString(),diagnostic,scenario,appVersion,buildFingerprint,error:e.message,rows},null,2));
    console.error(`Incomplete evidence saved: ${partial}`);throw e;
  } finally { clearTimeout(lifetime); process.off('SIGINT', closeOnSignal); process.off('SIGTERM', closeOnSignal); if (browser) await browser.close(); }
  const groups = routes.flatMap(route=>['cold','warm'].map(cache=>{
    const values=rows.filter(row=>row.route===route&&row.cache===cache);
    return {route,cache,samples:values.length,settledP50ms:percentile(values.map(r=>r.settledMs),.5),settledP95ms:percentile(values.map(r=>r.settledMs),.95),
      longTaskP50ms:percentile(values.map(r=>r.longMs),.5),lcpP50ms:percentile(values.map(r=>r.lcp),.5),maxCls:Math.max(...values.map(r=>r.cls)),maxNodes:Math.max(...values.map(r=>r.nodes)),
      dataTimingSamples:values.filter(r=>Number.isFinite(r.dataPaintMs)).length,
      dataReadyP50ms:percentile(values.map(r=>r.dataReadyMs).filter(Number.isFinite),.5),dataPaintP50ms:percentile(values.map(r=>r.dataPaintMs).filter(Number.isFinite),.5),
      readyToPaintP50ms:percentile(values.map(r=>r.readyToPaintMs).filter(Number.isFinite),.5)};
  }));
  const violations = rows.flatMap(row=>[
    row.cls>.1?`${row.route} ${row.cache} sample ${row.sample}: CLS ${row.cls}>0.1`:null,
    row.longMs>800?`${row.route} ${row.cache} sample ${row.sample}: long tasks ${row.longMs}ms>800ms`:null,
    row.nodes>4000?`${row.route} ${row.cache} sample ${row.sample}: DOM ${row.nodes}>4000`:null,
  ].filter(Boolean));
  transfer.filter(r=>r.asset.endsWith('.js')&&r.compressedBodyBytes>450*1024).forEach(r=>violations.push(`${r.asset}: compressed JS body >450KiB`));
  return { kind: 'single-browser cold/warm preview', diagnostic, scenario, appVersion, buildFingerprint, resumedFrom, freshBrowserPerPair, reducedMotion:process.env.UI_STRESS_REDUCED==='1'||diagnostic==='reduce', rows, groups, transfer, violations,
    limits: 'Cold browser cache only (OS/backend caches not flushed). 3 samples per condition remain directional; settledMs includes network-idle wait and is not TTI/INP. Node compressed body bytes exclude HTTP/TLS headers; browser transferSize includes browser-counted transfer overhead, while encodedBodySize also reports cached representation size. Three representative routes, not all-page coverage.' };
}
function latchStop(previous, current) { return previous || current; }
function validateBrowserReport(report) {
  assert.ok(Array.isArray(report.rows) && report.rows.length, 'Empty browser sample evidence');
  assert.ok(Array.isArray(report.groups) && report.groups.length, 'Empty browser sample groups');
  const routes = [...new Set(report.rows.map(row => row.route))];
  assert.ok(routes.every(route => ROUTES.includes(route)), 'Unknown sample route');
  const keys = new Set();
  for (const row of report.rows) {
    assert.ok(['cold', 'warm'].includes(row.cache) && [1, 2, 3].includes(row.sample), 'Invalid sample condition');
    const key = `${row.route}:${row.cache}:${row.sample}`;
    assert.ok(!keys.has(key), 'Duplicate browser sample'); keys.add(key);
    for (const metric of ['settledMs', 'lcp', 'longMs', 'cls']) assert.ok(Number.isFinite(row[metric]) && row[metric] >= 0, `Invalid sample metric ${metric}`);
  }
  assert.equal(report.rows.length, routes.length * 6, 'Incomplete cold/warm sample matrix');
  assert.equal(report.groups.length, routes.length * 2, 'Incomplete sample groups');
  for (const route of routes) for (const cache of ['cold', 'warm']) {
    const groups = report.groups.filter(group => group.route === route && group.cache === cache);
    assert.equal(groups.length, 1, 'Missing or duplicate sample group');
    assert.equal(groups[0].samples, 3, 'Each condition requires three samples');
    for (const metric of ['settledP50ms', 'settledP95ms', 'lcpP50ms', 'longTaskP50ms', 'maxCls']) assert.ok(Number.isFinite(groups[0][metric]) && groups[0][metric] >= 0, `Invalid group metric ${metric}`);
  }
}
function hasFailures(result) {
  return !!(result.stopped || result.errors || result.violations?.length || result.relativeRegression
    || result.rows?.some(row => row.issues?.length || row.blockedRequests?.length));
}
function comparisonReport(baseline, upgraded) {
  assert.equal(baseline.freshBrowserPerPair,upgraded.freshBrowserPerPair,'Different browser/cache process conditions');
  assert.equal(baseline.diagnostic,upgraded.diagnostic,'Different diagnostic interventions');
  assert.equal(baseline.scenario,upgraded.scenario,'Different user entry states');
  assert.equal(baseline.reducedMotion,upgraded.reducedMotion,'Different reduced-motion conditions');
  validateBrowserReport(baseline); validateBrowserReport(upgraded);
  assert.deepEqual([...new Set(baseline.rows.map(row=>row.route))].sort(), [...new Set(upgraded.rows.map(row=>row.route))].sort(), 'Different sampled routes');
  for(const row of upgraded.rows){
    const previous=baseline.rows.find(r=>r.route===row.route&&r.cache===row.cache&&r.sample===row.sample);assert.ok(previous,'Missing equivalent baseline sample');
    const kinds=r=>(r.identity?.modalVisibility || []).map(m=>m.kind || 'unknown').sort();
    assert.deepEqual(kinds(previous),kinds(row),'Different visible modal states: not an equivalent performance comparison');
  }
  const result={baseline,upgraded,violations:upgraded.violations,rows:[...baseline.rows,...upgraded.rows],regressionThresholdPercent:10,
    groupedComparisons:upgraded.groups.map(group=>{
      const beforeGroup=baseline.groups.find(g=>g.route===group.route&&g.cache===group.cache);assert.ok(beforeGroup,'Missing baseline condition');
      return {route:group.route,cache:group.cache,metrics:Object.fromEntries(['settledP50ms','settledP95ms','lcpP50ms','longTaskP50ms','maxCls'].map(metric=>{
        const before=beforeGroup[metric],after=group[metric],percent=before?(after/before-1)*100:null;
        return [metric,{baseline:before,upgraded:after,delta:after-before,deltaPercent:percent,
          relativeGateApplies:['settledP50ms','settledP95ms','lcpP50ms'].includes(metric),overTenPercent:percent!==null&&percent>10,
          newFromZero:before===0&&after>0,repeatedNewLongTask:metric==='longTaskP50ms'&&before===0&&after>50}];
      }))};
    })};
  result.relativeRegression=result.groupedComparisons.some(group=>Object.values(group.metrics).some(m=>(m.relativeGateApplies&&(m.overTenPercent||m.newFromZero))||m.repeatedNewLongTask));
  return result;
}
module.exports = { safeUrl, percentile, summarize, stopReason, runApi, comparisonReport, hasFailures, validateBrowserReport, latchStop, readOnlyGet: get };
if (require.main === module) (async () => {
  const mode = process.argv[2], label = process.env.UI_STRESS_LABEL || (mode==='compare'?(process.env.UI_STRESS_REDUCED==='1'?'baseline-upgraded-reduced':'baseline-upgraded'):mode==='diagnose'?'motion':process.argv[3] || mode);
  assert.ok(['api','browser','compare','diagnose','measure','compare-saved'].includes(mode)); assert.match(label, /^[a-z0-9-]+$/i);
  const credentials = mode==='compare-saved'?null:await auth(); let result;
  if(mode==='compare-saved') {
    const read=flag=>{assert.ok(process.argv.includes(flag),`${flag} required`);const file=fs.realpathSync(process.argv[process.argv.indexOf(flag)+1]);assert.ok(file.startsWith('/private/tmp/growth-ui1950-proof/'));return JSON.parse(fs.readFileSync(file,'utf8'));};
    result=comparisonReport(read('--baseline-json'),read('--candidate-json'));
  } else if (mode === 'compare') {
    const value = key => process.argv[process.argv.indexOf(key)+1];
    assert.ok(process.argv.includes('--base-build') && process.argv.includes('--candidate-build'), 'Both build paths required');
    const baseline = await preview(value('--base-build'),()=>runBrowser(credentials));
    await sleep(1000);
    const upgraded = await preview(value('--candidate-build'),()=>runBrowser(credentials));
    result = comparisonReport(baseline,upgraded);
  } else if(mode==='diagnose') {
    assert.ok(process.argv.includes('--candidate-build'),'Candidate build required');const conditions={};
    const selected=process.env.UI_STRESS_CONDITIONS?process.env.UI_STRESS_CONDITIONS.split(','):['normal','no-tab','no-modal','reduce'];
    assert.ok(selected.every(c=>['normal','no-tab','no-modal','reduce','modal-no-fade'].includes(c)),'Unknown diagnostic condition');
    for(const condition of selected) {
      process.env.UI_STRESS_DIAGNOSTIC=condition;
      console.log(`diagnostic condition: ${condition}`);
      conditions[condition]=await preview(process.argv[process.argv.indexOf('--candidate-build')+1],()=>runBrowser(credentials));
    }
    result={conditions,rows:Object.values(conditions).flatMap(c=>c.rows)};
  } else if(mode==='measure') {
    assert.ok(process.argv.includes('--build'),'Build path required');
    result=await preview(process.argv[process.argv.indexOf('--build')+1],()=>runBrowser(credentials));
  } else result = mode === 'api' ? await runApi(credentials.token) : await runBrowser(credentials);
  const dir = process.env.UI_STRESS_OUT || '/private/tmp/growth-ui1950-proof'; fs.mkdirSync(dir, { recursive: true });
  const output = path.join(dir, `stress-${mode}-${label}.json`); fs.writeFileSync(output, JSON.stringify({ at: new Date().toISOString(), ...result }, null, 2));
  console.log(JSON.stringify({ output, errors: result.errors, stages: result.stages, stopped: result.stopped, rows: result.rows?.length }));
  if (hasFailures(result)) process.exitCode = 1;
})().catch(e => { console.error(e.message); process.exitCode = 1; });
