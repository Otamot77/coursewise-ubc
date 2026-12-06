import { validateUsage } from './lib/analytics.mjs';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validApiPath } from './lib/grades.mjs';
import { chooseDistribution } from './lib/planner.mjs';
import { findCourseMatches, autocompleteCourses } from './lib/course-search.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';
const UPSTREAM = process.env.GRADE_API_BASE || 'https://ubcgrades.com/api';
const TTL = 24 * 60 * 60 * 1000;
const cache = new Map();
let localIndex = null;
let localMetadata = null;
let localCoverage = null;
let catalog = [];
let catalogSubjects = { UBCV: [], UBCO: [] };
let initialized=false, catalogInitialized=false;
function ensureData(res) {
 if(initialized)return;
 initialized=true;
 const started=performance.now();
 try {
  const indexFile = path.join(root, 'data', 'course-index.json.gz');
  if (existsSync(indexFile)) {
    localIndex = JSON.parse(gunzipSync(readFileSync(indexFile)));
    const metaFile = path.join(root, 'data', 'metadata.json');
    if (existsSync(metaFile)) localMetadata = JSON.parse(readFileSync(metaFile, 'utf8'));
    const coverageFile = path.join(root, 'data', 'coverage.json');
    if (existsSync(coverageFile)) localCoverage = JSON.parse(readFileSync(coverageFile, 'utf8'));
    console.log(`Loaded ${Object.keys(localIndex).length} local PAIR course profiles.`);
  }
} catch (error) {
  console.error('Local grade index could not be loaded; using the public API:', error.message);
  localIndex = null;
 }
 res?.setHeader('Server-Timing', 'archive;dur='+ (performance.now()-started).toFixed(1));
}
function ensureCatalog(res){
 ensureData(res);
 if(!localIndex||catalogInitialized)return;
 const started=performance.now();
    catalog = Object.entries(localIndex).map(([key, profile]) => {
      const [campus, subject, course] = key.split(':');
      const title = profile.stats?.course_title || '';
      const average = profile.stats?.average ?? null;
      const latest = profile.coverage?.latestPublished || profile.coverage?.latest || '';
      const dist=chooseDistribution(profile);
      const attain85=dist ? 100 * (dist.bins[9]+dist.bins[10]) / dist.n : null;
      const years=profile.history?.yearsessions ?? {};
      const history=Object.entries(years).filter(([term,val])=>/^\d{4}[WS]$/.test(term)&&typeof val==='number'&&Number.isFinite(val));
      const latestHistoryYear=history.length?Math.max(...history.map(([t])=>Number(t.slice(0,4)))):null;
      const recentHistory=latestHistoryYear==null?[]:history.filter(([t])=>Number(t.slice(0,4))>=latestHistoryYear-4);
      const consistencyRange=recentHistory.length>=3 ? Math.max(...recentHistory.map(([,v])=>v))-Math.min(...recentHistory.map(([,v])=>v)):null;
      return { campus, subject, course, title, average, latest,
        sessions: profile.coverage?.yearsessions ?? 0,attain85,
        distributionTerm:dist?.session??null,distributionN:dist?.n??null,consistencyRange };
    });
    catalogSubjects = {
      UBCV: [...new Set(catalog.filter(c => c.campus === 'UBCV').map(c => c.subject))].sort(),
      UBCO: [...new Set(catalog.filter(c => c.campus === 'UBCO').map(c => c.subject))].sort()
    };

 catalogInitialized=true;
 const timing=res?.getHeader('Server-Timing');
 res?.setHeader('Server-Timing',(timing?timing+', ':'')+'catalog;dur='+ (performance.now()-started).toFixed(1));
}

const INITIAL_ROUTES = Object.freeze({ '/': 'home', '/my-classes': 'classes', '/explore': 'explore', '/course': 'course', '/gpa': 'gpa', '/data': 'data' });

/** Mark the correct page active in the HTML response, before the browser loads JS.
 * All other pages receive the native hidden attribute, preventing a flash of Home.
 * The client router still keeps navigation states up-to-date after initialization.
 */
function renderInitialPage(html, pathname) {
  const active = INITIAL_ROUTES[pathname] ?? 'home';
  return html.replace(/<section\b[^>]*\bdata-page="([^"]+)"[^>]*>/g, (tag, pageName) => {
    if (!Object.values(INITIAL_ROUTES).includes(pageName)) return tag;
    const reset = tag
      .replace(/\s+hidden(?=\s|>)/g, '')
      .replace(/\bclass="([^"]*)"/, (_, cls) => {
        const classes = cls.split(/\s+/).filter(c => c && c !== 'is-active');
        if (pageName === active) classes.push('is-active');
        return `class="${classes.join(' ')}"`;
      });
    return pageName === active ? reset : reset.replace(/>$/, ' hidden>');
  });
}

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2' };

async function upstream(pathname) {
  let sawUnavailable = false;
  for (const version of ['v3', 'v2']) {
    let response;
    try {
      response = await fetch(`${UPSTREAM}/${version}/${pathname}`, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
    } catch (error) {
      throw new Error(`Grade source could not be reached (${error.name === 'TimeoutError' ? 'timeout' : 'network error'}).`);
    }
    if (response.status === 404) { sawUnavailable = true; continue; }
    if (!response.ok) throw new Error(`Grade source returned HTTP ${response.status}.`);
    let data;
    try { data = await response.json(); } catch { throw new Error('Grade source returned invalid JSON.'); }
    return { data, version };
  }
  return { data: null, version: sawUnavailable ? 'unavailable' : null };
}

async function profile(campus, subject, course) {
  const base = `${campus}/${subject}/${course}`;
  const jobs = [
    ['stats', `course-statistics/${base}`],
    ['history', `course-statistics/average-history/${base}`],
    ['teachingTeam', `course-statistics/teaching-team/${base}`]
  ];
  const settled = await Promise.allSettled(jobs.map(([, route]) => upstream(route)));
  const values = {}; const sources = {}; let failures = 0;
  settled.forEach((outcome, i) => {
    const key = jobs[i][0];
    if (outcome.status === 'fulfilled') {
      values[key] = outcome.value.data;
      sources[key] = outcome.value.version;
    } else {
      failures++;
      values[key] = null;
      sources[key] = 'error';
    }
  });
  if (failures === jobs.length) throw new Error('Historical grade provider is temporarily unreachable.');
  return { ...values, sources, fetchedAt: new Date().toISOString() };
}

const sendJSON = (res, code, body, cachePublic=false) => {
  const headers={ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cachePublic && code===200 ? 'public, max-age=0, must-revalidate' : 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if(cachePublic && code===200)headers['Vercel-CDN-Cache-Control']='public, s-maxage=3600';
  res.writeHead(code, headers);
  res.end(JSON.stringify(body));
};
let analyticsWindow=0,analyticsCount=0;
async function handleAnalytics(req,res){
  const token=process.env.POSTHOG_PROJECT_TOKEN;
  if(!token||process.env.VERCEL_ENV==='preview')return sendJSON(res,200,{accepted:false});
  try{if(new URL(req.headers.origin||'').host!==req.headers.host)return sendJSON(res,403,{accepted:false})}catch{return sendJSON(res,403,{accepted:false})}
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return sendJSON(res,415,{accepted:false});
  const now=Date.now();if(now-analyticsWindow>60000){analyticsWindow=now;analyticsCount=0}if(analyticsCount>=120)return sendJSON(res,429,{accepted:false});
  let chunks=[],size=0;try{for await(const chunk of req){size+=chunk.length;if(size>384)return sendJSON(res,413,{accepted:false});chunks.push(chunk)}const value=validateUsage(JSON.parse(Buffer.concat(chunks).toString('utf8')));if(!value)return sendJSON(res,400,{accepted:false});analyticsCount++;
  const result=await fetch('https://us.i.posthog.com/i/v0/e/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,...value}),signal:AbortSignal.timeout(2500)});return sendJSON(res,200,{accepted:result.ok})}catch{return sendJSON(res,200,{accepted:false})}
}
const server = http.createServer(async (req, res) => {
  if(req.method==='POST'&&req.url==='/api/analytics')return handleAnalytics(req,res);
  if (!['GET', 'HEAD'].includes(req.method)) return sendJSON(res, 405, { error: 'Method not allowed' });
  let url;
  try { url = new URL(req.url, `http://${HOST}:${PORT}`); } catch { return sendJSON(res, 400, { error: 'Invalid URL' }); }
  if (url.pathname === '/api/course-search') {
    const campus=url.searchParams.get('campus')||'UBCV';
    const q=url.searchParams.get('q')||'';
    if(!/^(UBCV|UBCO)$/.test(campus)||q.length>80)return sendJSON(res,400,{error:'Invalid course search.'});
    ensureCatalog(res);
    if(!localIndex)return sendJSON(res,503,{error:'Course search requires the complete local grade archive. Download the with-data version or import the source dataset.'});
    return sendJSON(res,200,url.searchParams.get('mode')==='autocomplete'?autocompleteCourses(catalog,campus,q):findCourseMatches(catalog,campus,q));
  }
  if (url.pathname === '/api/course') {
    const campus = url.searchParams.get('campus') || '';
    const subject = url.searchParams.get('subject') || '';
    const course = url.searchParams.get('course') || '';
    if (!validApiPath(campus, subject, course)) return sendJSON(res, 400, { error: 'Expected campus (UBCV/UBCO), subject and course.' });
    const key = `${campus}/${subject}/${course}`;
    try {
      ensureData(res);
      const localProfile = localIndex?.[`${campus}:${subject}:${course}`];
      if (localProfile) return sendJSON(res, 200, { ...localProfile,
        sources: { stats: 'local PAIR CSV', history: 'local PAIR CSV', teachingTeam: 'local PAIR CSV' },
        fetchedAt: localMetadata?.generatedAt ?? null },true);
      // A fabricated code must never fall through to an empty-looking course report.
      if(localIndex)return sendJSON(res,404,{error:'Course not found in the local grade archive.'});
      const cached = cache.get(key);
      if (cached && Date.now() - cached.time < TTL) return sendJSON(res, 200, cached.data);
      const data = await profile(campus, subject, course);
      if(data.stats==null && data.history==null && data.teachingTeam==null)return sendJSON(res,404,{error:'No historical course record found.'});
      if (data.sources.stats !== 'error') { if(cache.size>=256)cache.delete(cache.keys().next().value);cache.set(key, { time: Date.now(), data }); }
      return sendJSON(res, 200, data);
    } catch (err) { return sendJSON(res, 503, { error: err.message }); }
  }
  if (url.pathname === '/api/catalog') {
    ensureCatalog(res);
    if (!localIndex) return sendJSON(res, 404, { error: 'Course catalog needs the locally imported PAIR dataset. See README for import instructions.' });
    const campus = url.searchParams.get('campus') || 'UBCV';
    const subject = (url.searchParams.get('subject') || '').trim().toUpperCase();
    const subjectPrefix = (url.searchParams.get('subjectPrefix') || '').trim().toUpperCase();
    const level = url.searchParams.get('level') || '';
    const q = (url.searchParams.get('q') || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const sort = url.searchParams.get('sort') || 'recent';
    const min85 = url.searchParams.get('min85') || '';
    const fullRecent = url.searchParams.get('recentComplete') || '';
    const consistency = url.searchParams.get('maxRange') || '';
    const pageValue = Number(url.searchParams.get('page') || 1);
    if (!/^(UBCV|UBCO)$/.test(campus) || (subject && !/^[A-Z]{2,6}$/.test(subject)) || (subjectPrefix && !/^[A-Z]{1,6}$/.test(subjectPrefix)) || !['', '100','200','300','400','500','600'].includes(level) || q.length > 80 ||
        !['recent', 'name', 'average','attain85','consistent'].includes(sort) || !['','10','20','30','40','50'].includes(min85) || !['','1'].includes(fullRecent) || !['','10','15','20'].includes(consistency) || !Number.isInteger(pageValue) || pageValue < 1 || pageValue > 10000) {
      return sendJSON(res, 400, { error: 'Invalid catalog filters.' });
    }
    const filtered = catalog.filter(x => x.campus === campus && (!subject || x.subject === subject) && (!subjectPrefix || x.subject.startsWith(subjectPrefix)) && (!level || (level === '600' ? Number(x.course.slice(0,3)) >= 600 : Math.floor(Number(x.course.slice(0,3)) / 100) * 100 === Number(level))) &&
      (!q || `${x.subject} ${x.course} ${x.subject}${x.course} ${x.title}`.toUpperCase().includes(q) ||
        `${x.subject} ${x.course}`.includes(q.replace(/_/g, ' '))) &&
      (!min85 || x.attain85 !== null && x.attain85>=Number(min85)) &&
      (!fullRecent || x.distributionTerm && Number(x.distributionTerm.slice(0,4))>=2021) &&
      (!consistency || x.consistencyRange !== null && x.consistencyRange<=Number(consistency)));
    filtered.sort((a, b) => {
      if (sort === 'name') return `${a.subject} ${a.course}`.localeCompare(`${b.subject} ${b.course}`);
      if (sort === 'average') return (b.average ?? -1) - (a.average ?? -1) || `${a.subject} ${a.course}`.localeCompare(`${b.subject} ${b.course}`);
      if (sort === 'attain85') return (b.attain85 ?? -1) - (a.attain85 ?? -1) || `${a.subject} ${a.course}`.localeCompare(`${b.subject} ${b.course}`);
      if (sort === 'consistent') return (a.consistencyRange ?? Infinity) - (b.consistencyRange ?? Infinity) || `${a.subject} ${a.course}`.localeCompare(`${b.subject} ${b.course}`);
      return b.latest.localeCompare(a.latest) || `${a.subject} ${a.course}`.localeCompare(`${b.subject} ${b.course}`);
    });
    const perPage = 9;
    return sendJSON(res, 200, {
      page: pageValue, perPage, total: filtered.length, subjects: catalogSubjects[campus],
      results: filtered.slice((pageValue - 1) * perPage, pageValue * perPage)
    });
  }
  if (url.pathname === '/api/coverage') {
    ensureData(res);
    if (!localIndex || !localCoverage) return sendJSON(res, 404, { error: 'Local coverage dataset has not been imported.' });
    return sendJSON(res, 200, { metadata: localMetadata, sessions: localCoverage.sessions },true);
  }
  if (url.pathname === '/api/health') { ensureData(res); return sendJSON(res, 200, {
    ok: true, source: localIndex ? 'Local UBC PAIR CSV + API fallback' : 'UBCGrades API',
    indexedCourses: localIndex ? Object.keys(localIndex).length : 0,
    coursesWithPublishedAverages: localMetadata?.coursesWithAnyPublishedAverage ?? null,
    latestDataset: localCoverage?.sessions?.reduce((latest, item) => latest > item.yearsession ? latest : item.yearsession, '') ?? null,
    mode: localIndex ? 'local-first' : 'live'
  }); }
  const requested = ['/', '/my-classes', '/explore', '/course', '/gpa', '/data'].includes(url.pathname) ? '/index.html' : url.pathname;
  let decoded;
  try { decoded = decodeURIComponent(requested); } catch { return sendJSON(res, 400, { error: 'Invalid filename' }); }
  const resolved = path.resolve(root, `.${decoded}`);
  if (!resolved.startsWith(root + path.sep)) return sendJSON(res, 403, { error: 'Forbidden' });
  // Only browser assets are public; never expose server code, tests or the grade archive.
  const relative = path.relative(root, resolved);
  const isPublicAsset = /^(assets|lib)[\\/]/.test(relative) &&
    ['.css', '.mjs', '.js', '.svg', '.json', '.txt', '.woff2'].includes(path.extname(resolved));
  if (relative !== 'index.html' && !isPublicAsset) return sendJSON(res, 404, { error: 'Not found' });
  try {
    const original = relative === 'index.html'
      ? await readFile(new URL('./index.html', import.meta.url))
      : await readFile(resolved);
    // The same HTML shell serves multiple URLs; set initial visibility on the server
    // so the homepage never flashes before the client-side module initializes.
    const content = requested === '/index.html'
      ? Buffer.from(renderInitialPage(original.toString('utf8'), url.pathname), 'utf8')
      : original;
    res.writeHead(200, { 'Content-Type': mime[path.extname(resolved)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'" });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch (error) {
    if (relative === 'index.html') {
      console.error('Coursewise HTML unavailable:', error.code || error.message);
      return sendJSON(res, 500, { error: 'Application frontend is unavailable.' });
    }
    return sendJSON(res, 404, { error: 'Not found' });
  }
});
if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  server.listen(PORT, HOST, () => {
    console.log(`Coursewise UBC listening at http://${HOST}:${PORT}`);
  });
}

export default server;
export { server, profile, upstream };
