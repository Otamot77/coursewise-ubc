import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const { server } = await import('../server.mjs');
let root;
before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  root = `http://127.0.0.1:${server.address().port}`;
});
after(async () => await new Promise(resolve => server.close(resolve)));

test('health endpoint reports whether the local archive has been indexed', async () => {
  const response = await fetch(`${root}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.ok(['live', 'local-first'].includes(body.mode));
  assert.ok(Number.isInteger(body.indexedCourses));
});

test('coverage endpoint returns provenance when locally indexed', async () => {
  const response = await fetch(`${root}/api/coverage`);
  assert.ok([200, 404].includes(response.status));
  const body = await response.json();
  if (response.ok) {
    assert.ok(body.sessions.length > 0);
    assert.ok(body.sessions.every(x => x.campus === 'UBCV' || x.campus === 'UBCO'));
    assert.ok(body.metadata.indexedCourses > 0);
  } else assert.ok(body.error);
});

test('invalid input rejected before querying any grade provider', async () => {
  const response = await fetch(`${root}/api/course?campus=UBCV&subject=%2E%2E%2Fetc&course=100`);
  assert.equal(response.status, 400);
});

test('frontend is served without exposing compressed indexes as static files', async () => {
  const home = await fetch(`${root}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Workday/i);
  const forbidden = await fetch(`${root}/data/course-index.json.gz`);
  assert.equal(forbidden.status, 404);
});


test('full searchable catalog supports course and title filters without exposing raw records', async () => {
  const response=await fetch(`${root}/api/catalog?campus=UBCV&q=CPEN%20221&page=1`);
  if (response.status===404) {
    assert.match((await response.json()).error, /imported PAIR dataset/);
    return;
  }
  assert.equal(response.status,200);
  const data=await response.json();
  assert.ok(data.total>=1);
  assert.ok(data.results.some(x=>x.subject==='CPEN' && x.course.startsWith('221')));
  assert.ok(data.results.every(x=>x.campus==='UBCV'));
  assert.ok(data.results.every(x=>!('recentSections' in x)));
  assert.ok(data.subjects.includes('CPEN'));
});

test('catalog rejects invalid filters and oversized queries', async () => {
  const r=await fetch(`${root}/api/catalog?campus=BAD`);
  assert.ok([400,404].includes(r.status));
  if(r.status===400) assert.match((await r.json()).error,/Invalid catalog/);
});

test('catalog uses nine-item pages and supports year level + type-ahead subject prefix', async () => {
  const response = await fetch(`${root}/api/catalog?campus=UBCV&subjectPrefix=CP&level=200&page=1`);
  if (response.status === 404) return; // Source-only mode has no catalog.
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.perPage, 9);
  assert.ok(data.results.length <= 9);
  assert.ok(data.results.length > 0);
  assert.ok(data.results.every(x => x.subject.startsWith('CP') && Number(x.course.slice(0, 3)) >= 200 && Number(x.course.slice(0,3)) < 300));
  assert.ok(data.subjects.includes('CPEN'));
});

test('catalog rejects invalid level or subject prefix filters', async () => {
  const invalid = await fetch(`${root}/api/catalog?campus=UBCV&subjectPrefix=CP1&level=900`);
  assert.ok([400,404].includes(invalid.status));
  if (invalid.status === 400) assert.match((await invalid.json()).error, /Invalid catalog/);
});

test('primary sections have distinct direct URLs served by the application', async () => {
  for (const page of ['/my-classes', '/explore', '/gpa', '/data', '/course?campus=UBCV&subject=CPSC&course=110']) {
    const response = await fetch(`${root}${page}`);
    assert.equal(response.status, 200, page);
    const html = await response.text();
    assert.match(html, /data-page="home"/);
    assert.match(html, /data-page="course"/);
    assert.match(html, /id="homeForm"/);
  }
});


test('My Classes includes the local-only grade goal planner', async () => {
  const response = await fetch(`${root}/my-classes`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /id="gradePlanner"/);
  assert.match(html, /id="plannerTarget"/);
  assert.match(html, /id="plannerRows"/);
  const lib = await fetch(`${root}/lib/planner.mjs`);
  assert.equal(lib.status, 200);
  assert.match(await lib.text(), /calculateGradePlan/);
});

test('instructor comparison analytics module is served without needing private data', async () => {
  const response = await fetch(`${root}/lib/instructors.mjs`);
  assert.equal(response.status, 200);
  const code = await response.text();
  assert.match(code, /compareInstructors/);
  assert.match(code, /shared/);
  const app = await fetch(`${root}/assets/app.mjs`);
  assert.equal(app.status, 200);
  assert.match(await app.text(), /renderInstructorComparison/);
});

test('Workday XLSX importer is locally served and wired into My Classes', async () => {
  const importer=await fetch(`${root}/lib/workday-xlsx.mjs`);
  assert.equal(importer.status,200);
  assert.match(await importer.text(),/parseWorkdayXlsx/);
  const page=await fetch(`${root}/my-classes`);
  const html=await page.text();
  assert.match(html,/\.xlsx/);
  const app=await fetch(`${root}/assets/app.mjs`);
  const body=await app.text();
  assert.match(body,/await parseWorkdayXlsx\(file/);
  assert.match(body,/Only course codes and sections were extracted/);
});

test('course reports use explicit SVG histograms and saved lineups show compact insights', async () => {
  const charts=await fetch(`${root}/lib/charts.mjs`);
  assert.equal(charts.status,200);
  const code=await charts.text();
  assert.match(code,/gradeDistributionSvg/);
  assert.match(code,/rect class="distribution-svg-bar"/);
  assert.match(code,/historyTrendSvg/);
  assert.match(code,/compactTrendSvg/);
  const app=await fetch(`${root}/assets/app.mjs`);
  const body=await app.text();
  assert.match(body,/function renderCourseOverview/);
  assert.match(body,/lineup-row/);
  assert.match(body,/roster-table/);
  assert.match(body,/grade-grid/);
  assert.match(body,/Highest and lowest course-term averages/);
});

test('data source and footer distinguish UBC publication from community archive',async()=>{
  const page=await fetch(`${root}/data`);
  const html=await page.text();
  assert.match(html,/community-maintained archive/);
  assert.match(html,/cio.ubc.ca\/grade-distribution-report/);
  assert.match(html,/github.com\/DonneyF\/ubc-pair-grade-data/);
  assert.match(html,/UBCGrades API/);
  const footer = html.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)?.[0] ?? '';
  assert.ok(footer.includes('href="https://github.com/Otamot77/coursewise-ubc"'));
  assert.doesNotMatch(footer,/DonneyF/);
});

test('each route renders its own view immediately, without flashing the home page', async () => {
  const routes = {
    '/': 'home',
    '/my-classes': 'classes',
    '/explore': 'explore',
    '/course?campus=UBCV&subject=CPSC&course=110': 'course',
    '/gpa': 'gpa',
    '/data': 'data'
  };
  for (const [path, expected] of Object.entries(routes)) {
    const response = await fetch(`${root}${path}`);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    const sections = [...html.matchAll(/<section\b[^>]*\bdata-page="([^"]+)"[^>]*>/g)]
      .map(([tag, name]) => ({
        name,
        active: /\bis-active\b/.test(tag),
        hidden: /\shidden(?=\s|>)/.test(tag)
      }));
    assert.equal(sections.length, 6, `Expected six page views at ${path}`);
    assert.deepEqual(sections.filter(view => view.active).map(view => view.name), [expected], path);
    assert.ok(sections.every(view => view.hidden === (view.name !== expected)), `Wrong initial hidden states at ${path}`);
  }
});



test('data-backed grade discovery only compares fully published distributions and validates filters', async () => {
  for (const q of ['min85=99', 'recentComplete=2', 'sort=bogus', 'maxRange=-1']) {
    const response=await fetch(`${root}/api/catalog?campus=UBCV&${q}`);
    // The standalone source-only distribution has no private catalog.
    if (response.status===404) continue;
    assert.equal(response.status,400,q);
  }
  const response=await fetch(`${root}/api/catalog?campus=UBCV&subject=CPEN&q=CPEN%20211&sort=attain85&min85=10&recentComplete=1`);
  if(response.status===404)return;
  assert.equal(response.status,200);
  const result=await response.json();
  assert.ok(result.total>=1);
  assert.ok(result.results.every(row=>row.attain85>=10 && row.distributionTerm && Number(row.distributionTerm.slice(0,4))>=2021));
  assert.ok(result.results.every(row=>Number.isFinite(row.distributionN) && row.distributionN>0));
  assert.ok(result.results.every(row=>!('distribution' in row) && !('recentSections' in row)));
  const stability=await fetch(`${root}/api/catalog?campus=UBCV&sort=consistent&maxRange=10`);
  assert.equal(stability.status,200);
  const consistent=await stability.json();
  assert.ok(consistent.results.every(row=>row.consistencyRange!==null && row.consistencyRange<=10));
});

test('My Classes serves lineup and swap controls; course reports serve the Passport', async () => {
  const classes=await (await fetch(`${root}/my-classes`)).text();
  for(const id of ['lineupSelect','newLineup','duplicateLineup','renameLineup','deleteLineup','swapPanel','undoSwapNotice'])
    assert.ok(classes.includes(`id="${id}"`),id);
  const app=await (await fetch(`${root}/assets/app.mjs`)).text();
  assert.match(app,/data-passport-target/);
  assert.match(app,/historicSemesterBaseline/);
  assert.match(app,/Find on Rate My Professors/);
  assert.doesNotMatch(app,/Grade spread \(std\. dev\.\)/);
  const p=await fetch(`${root}/lib/passport.mjs`);
  assert.equal(p.status,200);
  assert.match(await p.text(),/attainmentAtGrade/);
  const options=await fetch(`${root}/lib/lineups.mjs`);
  assert.equal(options.status,200);
  assert.match(await options.text(),/swapCourse/);
});


test('homepage search validates catalog membership and suggests real near matches', async () => {
  const invalid = await fetch(`${root}/api/course-search?campus=UBCV&q=FFFF222`);
  if(invalid.status===503){
    assert.match((await invalid.json()).error,/complete local grade archive/);
    return;
  }
  assert.equal(invalid.status,200);
  const result=await invalid.json();
  assert.equal(result.found,false);
  assert.equal(result.course,null);
  assert.ok(result.suggestions.every(x=>x.campus==='UBCV'&&x.subject!=='FFFF'));
  const exact=await fetch(`${root}/api/course-search?campus=UBCV&q=CPEN%20221A`);
  const matched=await exact.json();
  assert.equal(matched.found,true);
  assert.equal(matched.course.course,'221A');
  const typo=await fetch(`${root}/api/course-search?campus=UBCV&q=MTAH%20100`);
  const suggested=await typo.json();
  assert.equal(suggested.found,false);
  assert.ok(suggested.suggestions.some(x=>x.subject==='MATH'&&x.course==='100'));
  const fabricated=await fetch(`${root}/api/course?campus=UBCV&subject=FFFF&course=222`);
  assert.equal(fabricated.status,404);
  assert.match((await fabricated.json()).error,/not found/i);
});

test('course search rejects oversized and invalid campus inputs',async()=>{
  const invalid=await fetch(`${root}/api/course-search?campus=INVALID&q=CPSC%20110`);
  assert.equal(invalid.status,400);
  const long=await fetch(`${root}/api/course-search?q=${'A'.repeat(81)}`);
  assert.equal(long.status,400);
});

test('deployment exports the Node HTTP server and keeps private files private', async () => {
  const entry = await import('../server.mjs');
  assert.equal(entry.default, entry.server);
  for (const route of ['/server.mjs', '/package.json', '/data/metadata.json', '/data/coverage.json', '/tests/server.test.mjs']) {
    assert.equal((await fetch(root + route)).status, 404, route);
  }
  for (const route of ['/assets/styles.css', '/assets/redesign.css', '/assets/app.mjs', '/lib/instructors.mjs']) {
    const response = await fetch(root + route);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get('content-type'), /css|javascript/);
  }
});
