import { parseSchedule, normalizeSavedCourses, courseKey, courseLabel } from '../lib/schedule.mjs';
import { normalizeProfile, fmtPercent, historyRange, recentChange, GRADE_BANDS, GPA_EQUIVALENCIES, gpaEquivalency, aggregateDistributions, validApiPath } from '../lib/grades.mjs';
import { calculateGradePlan, chooseDistribution, DEFAULT_CREDITS, validCredits, validGrade } from '../lib/planner.mjs';
import { compareInstructors, availableInstructorTerms, instructorReport } from '../lib/instructors.mjs';
import { courseComparison } from '../lib/comparison.mjs';
import { distributionFromRows, gradeAtPercentile } from '../lib/distribution.mjs';
import { attainmentAtGrade, coursePassport, selectTermSections, historicalConsistency } from '../lib/passport.mjs';
import { readLineups, makeLineup, swapCourse, historicSemesterBaseline, MAX_LINEUPS } from '../lib/lineups.mjs';
import { gradeDistributionSvg, historyTrendSvg, compactTrendSvg, instructorTimelineSvg, groupedInstructorDistributionSvg } from '../lib/charts.mjs';
import { initAnalytics, recordUsage } from './analytics.mjs';
import { completedCourseStanding } from '../lib/completed.mjs';

const $ = id => document.getElementById(id);
const UBC_GPA_SOURCE = 'https://www.arts.ubc.ca/degree-planning/academic-performance/promotion-continuation-grading/';
const ROUTES = { '/': 'home', '/my-classes': 'classes', '/explore': 'explore', '/course': 'course', '/gpa': 'gpa', '/data': 'data' };
const page = ROUTES[window.location.pathname.replace(/\/$/, '') || '/'] || 'home';
document.body.dataset.activePage=page;
initAnalytics(page);
for (const view of document.querySelectorAll('[data-page]')) view.classList.toggle('is-active', view.dataset.page === page);
for (const nav of document.querySelectorAll('[data-nav]')) {
  const active = nav.dataset.nav === page || (page === 'course' && nav.dataset.nav === 'home');
  nav.classList.toggle('active', active);
  if (active) nav.setAttribute('aria-current', 'page');
}
const viewOptions={course:['grades','instructors','history'],classes:['classes','goals','standing']};
function currentView(kind){
 const params=new URLSearchParams(location.search);
 const v=params.get('view');
 if(viewOptions[kind].includes(v))return v;
 if(kind==='course'&&(params.get('instructor')||['#instructor-report','#instructor-comparison'].includes(location.hash)))return 'instructors';
 if(kind==='course'&&['#historical-trends','#more-historical-stats'].includes(location.hash))return 'history';
 return viewOptions[kind][0];
}
function viewHref(kind,view){
 const u=new URL(location.href);u.searchParams.delete('instructor');u.hash='';
 if(view===viewOptions[kind][0])u.searchParams.delete('view');else u.searchParams.set('view',view);
 return u.pathname+u.search;
}
function applyWorkspaceView(){
 const view=currentView('classes');
 document.querySelector('.workspace-dashboard').dataset.workspaceActive=view;
 for(const link of document.querySelectorAll('.view-tabs [data-workspace-view]')){
 if(link.dataset.workspaceView===view)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
 }
}
function navigateView(kind,view){
 if(!viewOptions[kind].includes(view))return;
 if(currentView(kind)!==view){history.pushState(null,'',viewHref(kind,view));if(kind==='course'&&detailedCourse){const state=instructorSelections.get(courseKey(detailedCourse));if(state){state.reportName=null;state.reportTerm='all'}}}
 if(kind==='course')renderDedicated();else applyWorkspaceView();
 document.querySelector('.view-tabs [data-'+(kind==='course'?'course':'workspace')+'-view="'+view+'"]')?.focus({preventScroll:true});
 window.scrollTo({top:0,behavior:'instant'});
}
document.addEventListener('click',e=>{
 const link=e.target.closest('[data-course-view],[data-workspace-view]');
 if(!link||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;
 e.preventDefault();
 if(link.dataset.courseView&&page==='course')navigateView('course',link.dataset.courseView);
 if(link.dataset.workspaceView&&page==='classes')navigateView('classes',link.dataset.workspaceView);
});
window.addEventListener('popstate',()=>{
 if(page==='course'){
  const state=detailedCourse&&instructorSelections.get(courseKey(detailedCourse));
  const name=new URLSearchParams(location.search).get('instructor');
  if(state&&state.reportName!==name){state.reportName=name;state.reportSection='';state.reportTerm=window.history.state?.reportTerm||'all'}
  renderDedicated();
 }
 if(page==='classes')applyWorkspaceView();
});
const compactCharts=()=>matchMedia('(max-width: 700px)').matches;
const courseUrl = c => `/course?${new URLSearchParams({campus:c.campus,subject:c.subject,course:c.course})}`;
const STORAGE_KEY = 'coursewise:schedule:v1';
const LINEUPS_STORAGE = 'coursewise:semester-lineups:v1';
const PLANNER_STORAGE = 'coursewise:grade-planner:v1';
const PASSPORT_STORAGE = 'coursewise:passport-target:v1';
let passportTarget = 85;
try { const savedTarget = Number(localStorage.getItem(PASSPORT_STORAGE)??85); if (Number.isInteger(savedTarget) && savedTarget >= 0 && savedTarget <= 100) passportTarget = savedTarget; } catch { /* local storage may be disabled */ }
let plannerSettings = { target: 80, entries: {} };
try {
  const stored = JSON.parse(localStorage.getItem(PLANNER_STORAGE) || '{}');
  if (validGrade(stored.target)) plannerSettings.target = stored.target;
  if (stored.entries && typeof stored.entries === 'object' && !Array.isArray(stored.entries)) plannerSettings.entries = stored.entries;
} catch { /* Storage unavailable or outdated */ }
function savePlanner() {
  const allowed = new Set(courses.map(courseKey));
  for (const key of Object.keys(plannerSettings.entries)) if (!allowed.has(key)) delete plannerSettings.entries[key];
  try { localStorage.setItem(PLANNER_STORAGE, JSON.stringify(plannerSettings)); } catch { /* Storage unavailable */ }
  persistLineups();
}

const escapeHTML = input => String(input ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let courses = [];
let profiles = new Map();
let errors = new Map();
let loading = new Set();
let selected = new Set();
let expanded = new Set();
let exampleMode = false;
let importOpen = false;

try { courses = normalizeSavedCourses(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')); } catch { courses = []; }
let lineupsState;
try { lineupsState = readLineups(JSON.parse(localStorage.getItem(LINEUPS_STORAGE) || 'null'),courses,plannerSettings); }
catch { lineupsState = readLineups(null,courses,plannerSettings); }
let {lineups,activeId:activeLineupId} = lineupsState;
const activeInitial=lineups.find(x=>x.id===activeLineupId);
courses = normalizeSavedCourses(activeInitial.courses);
plannerSettings = structuredClone(activeInitial.planner);
let swapDraft=null,undoSwap=null,swapSuggestionDelay=null,swapSuggestionRequest=0;
function persistLineups() {
  const current=lineups.find(x=>x.id===activeLineupId);
  if (current) {
    current.courses=normalizeSavedCourses(courses);
    current.planner=structuredClone(plannerSettings);
  }
  try { localStorage.setItem(LINEUPS_STORAGE,JSON.stringify({activeId:activeLineupId,lineups})); }
  catch { /* Storage unavailable; legacy keys still work */ }
}
function activateLineup(id) {
  if (id===activeLineupId || !lineups.some(x=>x.id===id))return;
  save(); // snapshot the old lineup first
  activeLineupId=id;
  const next=lineups.find(x=>x.id===id);
  courses=normalizeSavedCourses(next.courses);
  plannerSettings=structuredClone(next.planner);
  selected.clear(); expanded.clear(); swapDraft=null;undoSwap=null;
  $('undoSwapNotice').hidden=true;
  errors.clear();
  save();render();refreshAll();
}
function save() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(courses)); } catch { /* Storage disabled by browser */ } savePlanner(); }
function message(text, isError = false) {
  $('importMessage').textContent = text;
  $('importMessage').classList.toggle('error', isError);
  // When importing the first schedule, My Classes hides the setup form as
  // soon as courses arrive. Keep the success/error feedback visible.
  const feedback=$('workspaceFeedback');
  if(feedback){feedback.textContent=$('importCard').hidden?text:'';feedback.classList.toggle('error',isError);}
}

function addCourses(incoming) {
  const seen = new Map(courses.map(c => [courseKey(c), c]));
  let added = 0;
  for (const item of incoming) {
    const key = courseKey(item);
    if (seen.has(key)) {
      const current = seen.get(key);
      current.sections = [...new Set([...current.sections, ...item.sections])];
    } else if (courses.length < 35) { courses.push(item); seen.set(key, item); added++; }
  }
  save(); render(); refreshAll();
  return added;
}

async function refreshAll() {
  // Three simultaneous remote profile requests at most.
  const missing = courses.filter(c => !profiles.has(courseKey(c)) && !loading.has(courseKey(c)) && !errors.has(courseKey(c)));
  const workers = Array.from({ length: Math.min(3, missing.length) }, async () => {
    while (missing.length) {
      const c = missing.shift();
      if (!c) break;
      const key = courseKey(c); loading.add(key); render();
      try {
        const params = new URLSearchParams({ campus: c.campus, subject: c.subject, course: c.course });
        const response = await fetch(`/api/course?${params}`);
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
        profiles.set(key, normalizeProfile(payload));
      } catch (err) { errors.set(key, err?.message || 'Unable to fetch grades'); }
      finally { loading.delete(key); render(); }
    }
  });
  await Promise.all(workers);
}
function getScore(c) { return profiles.get(courseKey(c))?.average5 ?? null; }
function sortedCourses() {
  const items = courses.slice();
  switch ($('sortSelect').value) {
    case 'name': return items.sort((a, b) => courseLabel(a).localeCompare(courseLabel(b)));
    case 'average5': return items.sort((a, b) => (getScore(b) ?? -1) - (getScore(a) ?? -1));
    default: return items;
  }
}
function render() {
  const choices=$('lineupSelect');
  if (choices) choices.innerHTML=lineups.map(x=>`<option value="${escapeHTML(x.id)}" ${x.id===activeLineupId?'selected':''}>${escapeHTML(x.name)}</option>`).join('');
  $('lineupCount').textContent=`${lineups.length} saved ${lineups.length===1?'lineup':'lineups'} · Local to this browser`;
  $('duplicateLineup').disabled=lineups.length>=MAX_LINEUPS;
  $('newLineup').disabled=lineups.length>=MAX_LINEUPS;
  $('deleteLineup').disabled=lineups.length===1;
  const importer=$('importCard');
  if(importer)importer.hidden=!importOpen;
  const importButton=$('importToggle');
  if(importButton){importButton.hidden=false;importButton.textContent=importer?.hidden?'Import Workday':'Close import';importButton.setAttribute('aria-expanded',String(!importer?.hidden));}
  $('courseCount').textContent = courses.length;
  // Grade Goals remains visible alongside the course list; no jump link needed.
  $('courseEmpty').hidden = courses.length > 0;
  $('insightPanel').hidden = courses.length === 0;
  const count = courses.filter(c => profiles.get(courseKey(c))?.average != null).length;
  const hasScore = courses.map(c => getScore(c)).filter(x => x != null);
  const pending = loading.size;
  $('totalCourses').textContent = courses.length;
  $('coveredCourses').textContent = `${count} / ${courses.length}`;
  // Credit-weighted baseline, complete only: never quietly exclude a hard course.
  const baseline=historicSemesterBaseline(courses,profiles,plannerSettings.entries);
  $('semesterAverage').innerHTML=fmtPercent(baseline)+gpaNote(baseline);
  $('dataStatus').textContent = courses.length ? `${count} courses with data${pending ? ` · ${pending} loading` : ''}${errors.size ? ` · ${errors.size} unavailable` : ''}` : 'Add courses to see their historical insights.';
  $('courseCards').innerHTML = sortedCourses().map(c => renderCourse(c)).join('');
  renderSwapPanel();
  $('compareStrip').hidden = selected.size === 0;
  $('compareText').textContent = `${selected.size} selected for comparison (max 4)`;
  if (!$('comparePanel').hidden) renderComparison();
  if (page === 'classes') {renderPlanner();renderCompleted();applyWorkspaceView();}
}

const fmtCount = n => n == null ? '—' : n.toLocaleString();
// Instructor grade gaps are arithmetic differences of percentage grades.
// Use the requested compact "%" display (not a relative % change), and
// avoid rendering misleading "+0.0" or "-0.0" after rounding.
const fmtDelta = n => !Number.isFinite(n) ? '—'
  : `${Math.abs(n)<0.05?'0.0':`${n>0?'+':''}${n.toFixed(1)}`}%`;
const fmtGpa = percent => {
  const equivalent = gpaEquivalency(percent);
  if (!equivalent || equivalent.gpa === null) return '—';
  return `${equivalent.approximate ? '≈' : ''}${equivalent.gpa.toFixed(2)}`;
};
const gpaNote=(value,stacked=false)=>{const g=fmtGpa(value);return g==='—'?'':`<small class="gpa-equivalent ${stacked?'gpa-stacked':''}" title="Illustrative UBC Arts 4.33 conversion of this percentage, not average student GPA">${g} GPA</small>`};
const distSelections = new Map();
const instructorSelections = new Map();
let detailedCourse = null;
let dedicatedNotFound = false;
let dedicatedSuggestions = [];
let catalogPage = 1;
let catalogLast = null;
let catalogDelay = null;
let catalogRequest = 0;
let catalogController;

function renderHistory(profile) {
  if (!profile?.history?.length) return '<p class="notice-text">No published course-average history.</p>';
  return historyTrendSvg(profile.history, `Course means from ${profile.history[0].yearsession} to ${profile.history.at(-1).yearsession}`);
}

function latestTermSummary(profile) {
  const latest = profile?.history?.at(-1);
  const sessions = profile?.coverage?.sessionDetails || [];
  const recorded = latest ? sessions.find(x => x.yearsession === latest.yearsession) : null;
  return {latest, recorded};
}

function gradeSummary(profile){
  const {latest}=latestTermSummary(profile);
  if(!latest)return '';
  const term=selectTermSections(profile,latest.yearsession);
  const pass=term.truncated?null:aggregateDistributions(term.rows)?.passRate;
  const delta=profile.average5==null?null:latest.average-profile.average5;
  const note=delta==null?'':Math.abs(delta)<.05?'Matches 5-year average':`${Math.abs(delta).toFixed(1)} points ${delta<0?'below':'above'} 5-year average`;
  const recent=profile.history.filter(t=>Number(t.yearsession.slice(0,4))>=Number(latest.yearsession.slice(0,4))-4);
  return `<section class="grade-summary" aria-label="Course average summary">
    <div><b>${fmtPercent(latest.average)}</b>${escapeHTML(latest.yearsession)} average<small>${note}</small></div>
    <a href="${escapeHTML(viewHref('course','history'))}" aria-label="See grade history">${compactTrendSvg(recent,true)}</a>
    <div><b>${fmtPercent(profile.average5)}</b>5-year average</div>
    <div><b>${fmtPercent(pass)}</b>Passed</div></section>`;
}

function renderCourseOverview(profile) {
  const {latest}=latestTermSummary(profile);
  const metric=(label,grade)=>`<div class="overview-cell"><span>${label}</span><div><strong>${fmtPercent(grade)}</strong>${gpaNote(grade)}</div></div>`;
  return `<section class="course-overview summary-ribbon" aria-label="Course average summary">${metric('5-year average',profile?.average5)}${metric('Latest '+escapeHTML(latest?.yearsession||'term'),latest?.average)}${metric('All-time average',profile?.average)}</section><p class="ribbon-note"><a href="/gpa">GPA equivalents · UBC Arts 4.33 scale</a></p>`;
}
function renderCourseTrend(profile){
  const n=profile?.history?.length??0;
  return `<section id="historical-trends" class="course-overview-trend" aria-label="Historical course averages"><div class="overview-trend-heading"><h3>Historical course averages</h3><span>${n} recorded terms${n>24?' · latest 24 plotted':''}</span></div>${renderHistory(profile)}<p class="overview-trend-note">Published mean by academic session · Y-axis adapts to observed range · Not a grade distribution</p></section>`;
}

// Avoid rounding a small but nonzero share to 0.0%, or an uncertain
// 99.99% rank to an apparently perfect 100.0%.
function rankText(value){
 if(!Number.isFinite(value))return '—';
 for(let digits=1;digits<=8;digits++){
  const t=value.toFixed(digits),n=Number(t);
  if(value===0||value===100||(n>0&&n<100))return t;
 }
 return String(value);
}
function passportStandingMarkup(p,reverse=false) {
  if(reverse && p.distribution){
    const mark=gradeAtPercentile(p.distribution,percentileTarget/100);
    return `<strong>≈${fmtPercent(mark)}</strong><span>Estimated grade at percentile ${percentileTarget}</span><small>Based on grouped grades. Ties can affect rank.</small>`;
  }
  if (!p?.target) return '<strong>—</strong><span>No complete published distribution for this selection</span>';
  const t=p.target;
  const range=t.exact ? (t.reason==='above historical support'?'Above every recorded grade':t.reason==='at or below historical support'?'At or below the historical minimum possible grade':'Exact from published counts and grade limits') : `Possible below-target range ${rankText(100-t.atLeastUpper)}–${rankText(100-t.atLeastLower)}%${t.usedExtrema?' · uses reported grade limits':''}`;
  return `<strong>${t.exact?'':'≈'}${rankText(t.atOrAbove)}%</strong><span>earned ${passportTarget}% or higher</span><small>${t.exact?'':'≈'}${rankText(t.below)}% scored below</small><small class="rank-note">${escapeHTML(range)}</small>`;
}
function passportCoverageText(p) {
  if (!p) return 'No published grade evidence';
  const dated=p.fallbackOlder ? ` · Newer ${escapeHTML(p.latestTerm)} records exist; this selection uses ${escapeHTML(p.term)}` : '';
  if (p.partialTerm) return `Incomplete retained section list for ${escapeHTML(p.term)}. Full-term attainment is unavailable.`;
  if (!p.complete) return `Grade-band counts are incomplete or withheld for ${escapeHTML(p.term||'this selection')}; no percentile is inferred.`;
  return `Complete ${escapeHTML(p.term)} grade bands · ${fmtCount(p.sampleSize)} recorded grade outcomes · ${p.distribution.sections} section${p.distribution.sections===1?'':'s'}${dated}${p.sampleSize<10?' · small sample':''}${p.target?.ignoredExtrema?' · inconsistent reported grade limits ignored':''}`;
}
let percentileTarget=75;
function gradeControls(key,p,reverse){
 const value=reverse?percentileTarget:passportTarget;
 const label=reverse?'Target percentile':'Target grade percentage';
 return `<div class="grade-controls">
  <div class="switcher">${['Grade','Percentile'].map((mode,i)=>`<button type="button" aria-pressed="${Boolean(i)===reverse}" data-rank-mode="${mode}">${mode}</button>`).join('')}</div>
  <label><input type="number" min="0" max="100" step="1" aria-label="${label}" data-passport-number="${escapeHTML(key)}" value="${value}"/>${reverse?'':' %'}</label>
  <input type="range" min="0" max="100" step="1" aria-label="${label} slider" value="${value}" data-passport-target="${escapeHTML(key)}"/>
  <div class="rank-result" aria-live="polite" data-passport-standing>${passportStandingMarkup(p,reverse)}</div></div>`;
}
function markerGrade(p,reverse){
 if(!reverse)return passportTarget;
 return p.distribution?Number(gradeAtPercentile(p.distribution,percentileTarget/100).toFixed(1)):null;
}
function gradeStatistics(p,section){
  const c=p?.consistency;
  const threshold=mark=>`<div class="passport-rarity"><span>${mark}%+</span><strong>${p.thresholds[mark]?`${p.thresholds[mark].atOrAbove.toFixed(1)}%`:'—'}</strong></div>`;
  const median=p.median==null?'—':`${p.medianSource==='estimated from grade bands'?'≈':''}${fmtPercent(p.median)}`;
  return `    <p class="passport-coverage" data-passport-coverage>${passportCoverageText(p)}</p>
    <details class="passport-details"><summary>Distribution statistics</summary><div class="passport-quick-stats">
      <div><span>Selected ${section==='ALL'?'term':'section'} mean</span><strong>${fmtPercent(p.displayedMean)}</strong>${gpaNote(p.displayedMean)}</div>
      <div><span>Median grade</span><strong>${median}</strong><small>${p.medianSource==='published section'?'Published section median':p.medianSource==='estimated from grade bands'?'Estimated from grouped grades':'Not available'}</small></div>
      <div><span>Published grade outcomes</span><strong>${fmtCount(p.sampleSize)}</strong><small>${p.complete?'All grade bands present':'Complete total unavailable'}</small></div>
    </div>
    <div class="passport-rarity-list" aria-label="Historical grade rarity">${[80,85,90].map(threshold).join('')}</div>
    ${c?`<p class="passport-consistency">Course-term mean range (${escapeHTML(c.first)}–${escapeHTML(c.last)}): <strong>${fmtPercent(c.min)}–${fmtPercent(c.max)}</strong> across ${c.termCount} recorded terms. This is variation in <em>term averages</em>, not individual students’ grades.</p>`:''}
    <p class="passport-method">Historical outcomes, not a personal prediction. <a href="/data">Methodology</a></p></details>`;
}
function updatePassportSlider(event) {
  const key=event.target.dataset.passportTarget||event.target.dataset.passportNumber;
  if (!key) return false;
  const value=Number(event.target.value);
  if (!event.target.value||!Number.isInteger(value)||value<0||value>100) return true;
  const panel=event.target.closest('.distribution-panel');
  const individual=panel?.hasAttribute('data-individual');
  const state=(individual?instructorSelections:distSelections).get(key);
  const p=profiles.get(key);
  if (!panel||!state||!p) return true;
  if(state.reverse)percentileTarget=value;
  else{
    passportTarget=value;
    try { localStorage.setItem(PASSPORT_STORAGE,String(value)); } catch {}
  }
  const selected=individual
    ? {rows:selectedReportRows(instructorReport(p,state.reportName,state.reportTerm),state)}
    : selectTermSections(p,state.session,state.section);
  const report=individual?individualRanks(selected):coursePassport(p,{term:state.session,section:state.section,target:passportTarget});
  const slider=panel.querySelector('[data-passport-target]'),number=panel.querySelector('[data-passport-number]');
  if(slider!==event.target)slider.value=String(value);
  if(number!==event.target)number.value=String(value);
  panel.querySelector('[data-passport-standing]').innerHTML=passportStandingMarkup(report,state.reverse);
  const agg=aggregateDistributions(selected.rows);
  const plot=panel.querySelector('[data-passport-histogram]');
  if (plot&&agg) plot.innerHTML=gradeDistributionSvg(state.section==='ALL'&&selected.truncated?agg.bins.map(b=>({...b,incomplete:true})):agg.bins,`Published grades for ${individual?state.reportName:state.session}`,{targetGrade:markerGrade(report,state.reverse),compact:compactCharts()});
  return true;
}

function renderDistribution(profile, key) {
  const sections = profile?.recentSections ?? [];
  if (!sections.length) return '<p class="notice-text">No published section-level grade distributions are available for this course.</p>';
  const sessions = [...new Set(sections.map(x => x.yearsession))].sort().reverse();
  const defaultSession = coursePassport(profile)?.term || sessions[0];
  const state = distSelections.get(key) || { session: defaultSession, section: 'ALL' };
  if (!sessions.includes(state.session)) { state.session = sessions[0]; state.section = 'ALL'; }
  const sessionSections = selectTermSections(profile,state.session).rows.slice().sort((a,b) => a.section.localeCompare(b.section));
  if (state.section !== 'ALL' && !sessionSections.some(x => x.section === state.section)) state.section = 'ALL';
  distSelections.set(key,state);
  const chosen = selectTermSections(profile,state.session,state.section).rows;
  const aggregate = aggregateDistributions(chosen);
  if (!aggregate) return '<p class="notice-text">No grade data for this selection.</p>';
  // These are view-specific values, not global state. Keeping them in this
  // renderer prevents a ReferenceError after the course API request completes.
  const options = sessionSections.map(row => `<option value="${escapeHTML(row.section)}" ${row.section === state.section ? 'selected' : ''}>Section ${escapeHTML(row.section)}</option>`).join('');
  const selection=selectTermSections(profile,state.session,state.section);
  const truncated=state.section==='ALL' && selection.truncated;
  const missing = !aggregate.fullyPublished || truncated;
  const single = chosen.length === 1 ? chosen[0] : null;
  const visibleBins=truncated?aggregate.bins.map(b=>({...b,incomplete:true})):aggregate.bins;
  const p=coursePassport(profile,{term:state.session,section:state.section,target:passportTarget});
  const bins = gradeDistributionSvg(visibleBins,
    `Published grade-range counts for ${state.session}${state.section==='ALL' ? ', all available sections' : `, section ${state.section}`}`, {targetGrade:markerGrade(p,state.reverse),compact:compactCharts()});
  const status = Object.entries(aggregate.statuses).filter(([k,v]) => v !== null)
    .map(([k,v]) => `<span class="status-count">${escapeHTML(k)} <strong>${fmtCount(v)}</strong></span>`).join('');
  const source = [...new Set(chosen.map(x => x.source || 'unknown'))].join(' / ');
  const rate = truncated || aggregate.passRate == null ? '—' : `${aggregate.passRate.toFixed(1)}%`;
  const rowTable = `<div class="distribution-table"><table><thead><tr><th>Range</th><th>Letter</th><th>Reported count</th></tr></thead><tbody>${aggregate.bins.map(b => `<tr><td>${escapeHTML(b.range)}</td><td>${escapeHTML(b.label)}</td><td>${b.value == null ? 'Unavailable' : `${b.incomplete ? 'At least ' : ''}${fmtCount(b.value)}`}</td></tr>`).join('')}</tbody></table></div>`;
  return `<div class="distribution-panel" id="course-distribution" aria-label="Historical grade distribution">
    <div class="distribution-toolbar"><div><h4>Grade distribution</h4></div><div class="distribution-filters"><label>Academic session<select data-filter-session="${escapeHTML(key)}">${sessions.map(s => `<option value="${escapeHTML(s)}" ${s===state.session?'selected':''}>${escapeHTML(s)}</option>`).join('')}</select></label><label>Section<select data-filter-section="${escapeHTML(key)}"><option value="ALL" ${state.section === 'ALL' ? 'selected' : ''}>All sections</option>${options}</select></label></div></div>
    <div class="grade-grid"><div data-passport-histogram>${bins}</div>${gradeControls(key,p,!!state.reverse)}</div>
    <div class="sample">${p.complete?fmtCount(p.sampleSize)+' grades · ':''}${chosen.length} section${chosen.length===1?'':'s'}${p.sampleSize&&p.sampleSize<10?' · small sample':''}${p.fallbackOlder?' · newer records in '+escapeHTML(p.latestTerm):''}</div>
    ${missing ? `<p class="data-warning">${truncated?'The local index omits some sections from this term. Displayed counts are lower bounds, and full-term attainment is unavailable.':'Some grade bins are blank or privacy-suppressed. A ≥ count is a lower bound from published sections only; a blank is not zero. We never reconstruct withheld counts.'}</p>` : ``}
    <details class="distribution-breakdown"><summary>View counts and statistics</summary>${rowTable}${gradeStatistics(p,state.section)}
    <section class="section-stats-visible" aria-label="Section statistics">
      <div class="section-stats-title"><h5>More section statistics</h5><span>${single ? `Section ${escapeHTML(single.section)}` : 'All available sections'}</span></div>
      <div class="secondary-stat-grid">
        <div><span>Highest reported mark</span><strong>${fmtPercent(aggregate.high)}</strong></div>
        <div><span>Lowest reported mark</span><strong>${fmtPercent(aggregate.low)}</strong></div>
        <div><span>25th percentile</span><strong>${fmtPercent(single?.p25)}</strong></div>
        <div><span>75th percentile</span><strong>${fmtPercent(single?.p75)}</strong></div>
        <div><span>${aggregate.passRateSource === 'grade-bands' ? 'Grades ≥ 50%' : 'Pass rate (graded)'}</span><strong>${rate}</strong><small>${aggregate.passRateSource === 'grade-bands' ? 'From all 11 published grade bands' : aggregate.passRateSource === 'status' ? 'Explicit legacy pass/fail counts' : 'Not available for incomplete bins'}</small></div>
      </div>
      <p class="detail-copy">Quartiles are published for individual sections; choose a section to see its official statistics. Pass share uses older PAIR totals where available, or grades ≥50% when all grade bands are complete. A dash means unavailable, not zero.</p>
    </section>
    ${status ? `<div class="status-breakdown">Historical standing counts: ${status}</div>` : ''}
    <p class="detail-copy">Source: ${escapeHTML(source)}. ${aggregate.reported != null ? `Student count: ${escapeHTML(aggregate.sizeLabel.toLowerCase())}. ` : ''}${profile.coverage?.limitedSectionHistory ? 'The local index retains only the 120 newest section records; older semesters may be incomplete. ' : ''}${chosen.length > 1 ? 'Aggregated counts include only the available sections shown for this session; individual section summaries should be used for median and quartiles. ' : ''}Counts cover source grade categories, not a guaranteed current enrollment or an exact GPA distribution.</p>
  </details>
  </div>`;
}

function selectedReportRows(report,state){
  const row=report.rows.find(r=>r.yearsession+':'+r.section===state.reportSection);
  return row?[row]:report.rows;
}

function individualRanks(report){
  const distribution=distributionFromRows(report.rows,report.name);
  return {distribution,target:attainmentAtGrade(distribution,passportTarget)};
}

function difference(group){
  const d=group.difference;
  const tone=!Number.isFinite(d)||Math.abs(d)<.05?'neutral':d>0?'positive':'negative';
  return `<span class="change-${tone}" title="Term-matched reference: ${fmtPercent(group.referenceAverage)} across ${group.referenceSections} sections">${fmtDelta(d)}</span>`;
}

function gradeTotal(g){
  const d=g.distribution;
  return !d.sections?'—':(d.sections<g.sections?'≥ ':'')+fmtCount(d.total);
}

function comparisonView(active,all,state,key){
  const options=[50,55,60,64,68,72,76,80,85,90];
  const target=state.threshold??85;
  const index=options.indexOf(target)+1;
  const series=active.map(g=>({name:g.name,...g.distribution}));
  const share=d=>d.total?rankText(100*d.counts.slice(index).reduce((a,b)=>a+b,0)/d.total)+'%':'—';
  return `<div id="selected-instructor-comparison" tabindex="-1">
    <button type="button" class="text-button" data-instructor-toggle-compare="${key}">← All instructors</button>
    <div class="pair">${active.map((g,i)=>`<div class="pair-column">
      <select aria-label="Instructor ${i+1}" data-instructor-choice="${key}" data-slot="${i}">${all.filter(item=>item.name!==active[1-i].name).map(item=>`<option ${item===g?'selected':''}>${escapeHTML(item.name)}</option>`).join('')}</select>
      <p>${fmtPercent(g.average)} average · ${fmtCount(g.distribution.total)} grades · ${difference(g)} vs. course</p>
      <small>${g.distribution.sections} of ${g.sections} sections with complete counts${g.shared?' · '+g.shared+' shared':''}</small>
    </div>`).join('')}</div>
    <div class="pair-heading"><label>Students earning <select data-instructor-threshold="${key}">${options.map(mark=>`<option value="${mark}" ${target===mark?'selected':''}>${mark}% or higher</option>`).join('')}</select></label>
      ${series.map(d=>`<b aria-label="${escapeHTML(d.name)} earned ${target}% or higher, ${share(d)}">${share(d)}</b>`).join('')}</div>
    <div class="grouped-comparison-plot">${groupedInstructorDistributionSvg(series,{compact:compactCharts(),thresholdIndex:index})}</div>
    <details class="counts"><summary>View counts · complete sections only</summary><table><thead><tr><th>Grade</th>${series.map(d=>`<th>${escapeHTML(d.name)}</th>`).join('')}</tr></thead><tbody>
    ${GRADE_BANDS.map((b,i)=>`<tr><td>${b.range}</td>${series.map(d=>`<td>${d.total?fmtCount(d.counts[i]):'—'}</td>`).join('')}</tr>`).join('')}</tbody></table></details>
  </div>`;
}

function renderInstructorSectionReport(profile, key, state) {
  if (!state.reportName) return '';
  const report = instructorReport(profile, state.reportName, state.reportTerm || 'all');
  if (!report) return '<p class="notice-text">This educator does not have section records in the requested term.</p>';
  const chartRows=selectedReportRows(report,state);
  const aggregate=aggregateDistributions(chartRows);
  const ranks=individualRanks({rows:chartRows});
  const dist = aggregate ? gradeDistributionSvg(aggregate.bins, `${report.name}: published student counts by grade range`,{targetGrade:markerGrade(ranks,state.reverse),compact:compactCharts()}) : '<p class="notice-text">No grade distribution for these sections.</p>';
  const termOptions = report.terms.map(t=>`<option value="${escapeHTML(t)}" ${t===state.reportTerm?'selected':''}>${escapeHTML(t)}</option>`).join('');
  const partial = !aggregate?.fullyPublished;
  const rows = report.rows.map(row => {
    const quartiles = row.p25 == null && row.p75 == null ? '—' : `${fmtPercent(row.p25)} / ${fmtPercent(row.p75)}`;
    const n=distributionFromRows([row],row.yearsession)?.n;
    return `<details class="section-record">
      <summary><span>${escapeHTML(row.yearsession)} · Section ${escapeHTML(row.section)}</span><span>${n==null?'—':fmtCount(n)} grades</span><span>${fmtPercent(row.average)} average</span></summary>
      <dl>${[['Mean',fmtPercent(row.average)+gpaNote(row.average)],['Median',fmtPercent(row.median)],['25th / 75th',quartiles],['High / low',fmtPercent(row.high)+' / '+fmtPercent(row.low)],[escapeHTML(row.reportedKind||'Students'),fmtCount(row.reported)],['Attribution',row.educators?.length>1?'Shared record':'Named record']].map(([name,value])=>`<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>
    </details>`;
  }).join('');
  return `<section class="instructor-full-report" id="instructor-report" aria-labelledby="instructor-report-heading">
    <button class="text-button" type="button" data-instructor-close="${escapeHTML(key)}">← All instructors</button>
    <div class="profile-heading"><h3 id="instructor-report-heading">${escapeHTML(report.name)}</h3><button class="outline-btn" data-compare-with>Compare with…</button></div>
    <div class="profile-summary"><span>${fmtPercent(report.mean)} average</span><span>${difference(report)} vs. course</span><span>${gradeTotal(report)} grades</span><span>${report.sections} section${report.sections===1?'':'s'}${report.shared?' · '+report.shared+' shared':''}</span></div>
    <div class="distribution-panel" data-individual>
      <div class="profile-heading"><h4>Grade distribution</h4><div class="profile-filters"><select aria-label="Academic session" data-instructor-report-term="${escapeHTML(key)}"><option value="all" ${state.reportTerm==='all'?'selected':''}>All years</option>${state.reportTerm==='recent'?'<option value="recent" selected>Last 5 years</option>':''}${termOptions}</select>
      <select aria-label="Instructor section" data-instructor-section="${escapeHTML(key)}"><option value="">All sections</option>${report.rows.map(r=>{
        const id=r.yearsession+':'+r.section;
        return `<option value="${escapeHTML(id)}" ${state.reportSection===id?'selected':''}>${report.history.length>1?escapeHTML(r.yearsession)+' · ':''}Section ${escapeHTML(r.section)}</option>`;
      }).join('')}</select></div></div>
      <div class="grade-grid"><div data-passport-histogram>${dist}</div>${gradeControls(key,ranks,!!state.reverse)}</div>
      ${partial?'<p class="data-warning">Some counts are withheld. Visible totals are lower bounds.</p>':''}
    </div>
    <details class="profile-extra"><summary>Section averages over time and more statistics</summary>
    <a class="instructor-rmp-link" href="https://www.ratemyprofessors.com/search/professors/${key.startsWith('UBCO:')?'5436':'1413'}?q=${encodeURIComponent(report.name)}" target="_blank" rel="noopener noreferrer">Find on Rate My Professors ↗</a>
    <div class="instructor-report-metrics"><div><span>Instructor section mean</span><strong>${fmtPercent(report.mean)}</strong>${gpaNote(report.mean)}<small>${escapeHTML(report.method)}</small></div><div><span>± vs same-term sections</span><strong>${fmtDelta(report.difference)}</strong><small>Matched baseline ${fmtPercent(report.referenceAverage)} · ${report.referenceSections} sections</small></div><div><span>Graded sections</span><strong>${report.graded} / ${report.sections}</strong></div><div><span>${report.partialSizes?'Known student count ≥':'Reported / enrolled total'}</span><strong>${fmtCount(report.sizeTotal)}</strong></div><div><span>Section mean range</span><strong>${fmtPercent(report.low)}–${fmtPercent(report.high)}</strong></div></div>
    <div class="instructor-report-timeline"><h5>Recorded section averages over time</h5><p>Instructor-attributed sections (green) versus the published whole-course mean in matching terms (purple). Co-taught sections may be shared; this is not an instructor-effect estimate.</p>${instructorTimelineSvg(report.history,profile.history)}</div>
    </details>
    <section class="section-list" aria-label="Section-by-section results">${rows}</section>
    <p class="instructor-disclaimer">Names in the archive may represent instructors, TAs or other listed instructional staff. ${profile.coverage?.limitedSectionHistory?'The archive index retains only the newest 120 section records for this course, so older educator history is not exhaustive.':''}</p>
  </section>`;
}

function renderInstructorComparison(profile, key) {
  if (!profile) return '';
  const terms = availableInstructorTerms(profile);
  if (!terms.length) return `<section class="instructor-panel" id="instructor-comparison"><div class="instructor-head"><h3>Instructor section histories</h3><p>No section-level educator names are available from this course's data source. Teaching-team listings alone cannot support section-grade comparisons.</p></div></section>`;
  const linked = page === 'course' ? new URLSearchParams(location.search).get('instructor') : null;
  const state = instructorSelections.get(key) || {
    period:terms.find(t=>profile.recentSections.some(row=>row.yearsession===t&&row.educators?.some(n=>n.trim())))||'recent',
    sort:'mean', query:'', picks:[], showAll:false, showCompare:false, reportName:linked?.slice(0,120) || null, reportTerm:'all' };
  if (!(state.period === 'all' || state.period === 'recent' || terms.includes(state.period))) state.period='recent';
  const results = compareInstructors(profile, state.period);
  const all = results.instructors;
  const validNames = new Set(all.map(x => x.name));
  state.picks = state.picks.filter(x => validNames.has(x)).slice(0,2);
  const savedReport = state.reportName && instructorReport(profile,state.reportName,'all');
  if (savedReport) state.reportName=savedReport.name;
  else {state.reportName=null;state.reportTerm='all';}
  instructorSelections.set(key,state);
  const active = state.picks.map(name => all.find(x => x.name === name)).filter(Boolean);
  let filtered = all.filter(x => x.name.toLocaleLowerCase('en-CA').includes(state.query.toLocaleLowerCase('en-CA')));
  if (state.sort === 'mean') filtered.sort((a,b) => (b.average ?? -1) - (a.average ?? -1) || b.graded - a.graded);
  else if (state.sort === 'latest') filtered.sort((a,b) => (b.latest||'').localeCompare(a.latest||'') || b.graded - a.graded);
  else if (state.sort === 'name') filtered.sort((a,b) => a.name.localeCompare(b.name));
  const shown = state.showAll||state.query?filtered:filtered.slice(0,10);
  const termOpts = terms.map(term=>`<option value="${escapeHTML(term)}" ${state.period===term?'selected':''}>${escapeHTML(term)}</option>`).join('');
  const k=escapeHTML(key);
  const report=renderInstructorSectionReport(profile,key,state);
  if(report)return `<section class="instructor-panel" id="instructor-comparison">${report}</section>`;
  const period=`<select class="roster-period" aria-label="Period" data-instructor-period="${k}"><option value="recent" ${state.period==='recent'?'selected':''}>Last 5 years</option><option value="all" ${state.period==='all'?'selected':''}>All years</option>${termOpts}</select>`;
  const methodology=`<details class="instructor-method"><summary>About these grades</summary><p>Differences compare section averages to the course in matching terms, including each instructor’s own sections. Averages use student counts when available. Grade totals use complete sections only. Shared sections can appear for multiple instructors. <a href="/data">Methodology</a></p></details>`;
  if(state.showCompare&&active.length===2)return `<section class="instructor-panel" id="instructor-comparison">${period}${comparisonView(active,all,state,k)}${methodology}</section>`;
  const table=shown.length?`<table class="roster-table"><thead><tr>
    <th aria-label="Compare"></th><th><button data-sort-instructor="name">Instructor</button></th>
    <th><button data-sort-instructor="mean">Average</button></th><th title="Difference from the course average in matching terms">vs. course ⓘ</th>
    <th>Grades</th><th><button data-sort-instructor="sections">Sections</button></th></tr></thead><tbody>
    ${shown.map(g=>{
      const name=escapeHTML(g.name);
      const checked=state.picks.includes(g.name);
      return `<tr><td><input type="checkbox" data-instructor-pick="${k}" value="${name}" aria-label="Compare ${name}" ${checked?'checked':''}></td>
        <td><a class="roster-link" href="${escapeHTML(instructorUrl(detailedCourse,g.name))}" data-instructor-report="${k}" data-instructor-name="${name}">${name}</a><small>${gradeTotal(g)} grades · ${g.sections} sec.</small></td>
        <td>${fmtPercent(g.average)}${g.average==null?'':`<meter aria-hidden="true" max="100" value="${g.average}"></meter>`}</td>
        <td>${difference(g)}</td><td>${gradeTotal(g)}</td>
        <td title="Graded / attributed sections">${g.graded===g.sections?g.sections:g.graded+'/'+g.sections}<span aria-hidden="true">›</span></td></tr>`;
    }).join('')}</tbody></table>`:'<p class="notice-text">No matching instructors. Try another session or name.</p>';
  const mean=profile.history?.find(r=>r.yearsession===state.period)?.average;
  return `<section class="instructor-panel" id="instructor-comparison" aria-labelledby="instructor-title">${period}
    <div class="roster-top"><h3 id="instructor-title">Instructors <span>${filtered.length}</span></h3>
      <div class="roster-tools" ${all.length<=4?'hidden':''}>
      <input type="search" aria-label="Find instructor" data-instructor-query="${k}" placeholder="Find instructor…" value="${escapeHTML(state.query)}"/>
      <select aria-label="Sort instructors" data-instructor-sort="${k}">${Object.entries({mean:'Average',sections:'Sections',latest:'Latest',name:'Name'}).map(([id,title])=>`<option value="${id}" ${state.sort===id?'selected':''}>${title}</option>`).join('')}</select></div>
      <button type="button" data-start-compare class="outline-btn" ${all.length<2?'disabled':''}>${state.picks.length?'Cancel':'Compare'}</button>
      <span class="compare-hint" role="status">${state.picks.length?'Select another instructor':all.length>1?'Select two to compare':''}</span>
    </div>
    ${state.picks.length?`<p class="picked">Comparing ${escapeHTML(state.picks[0])}</p>`:''}
    ${table}
    ${filtered.length>10&&!state.query?`<button class="text-button roster-more" type="button" data-instructor-more="${k}">${state.showAll?'Show fewer instructors':`All ${filtered.length} instructors ↓`}</button>`:''}
    <p class="roster-note">${[mean!=null?'Course average '+fmtPercent(mean):'',results.unassigned?`${results.unassigned} section${results.unassigned===1?' has':'s have'} no listed instructor`:'',results.truncated&&['all','recent'].includes(state.period)?'Limited section history':''].filter(Boolean).join(' · ')}</p>
    ${methodology}</section>`;
}

function renderCourse(c, standalone = false) {
  const key=courseKey(c), profile=profiles.get(key), pending=loading.has(key), error=errors.get(key);
  const status=error ? `<span class="status-dot amber"></span><span title="${escapeHTML(error)}">Historical source unavailable</span>`
    : pending ? '<span class="status-dot gray"></span>Loading grade history…'
    : profile?.average != null ? '<span class="status-dot"></span>Published historical records'
    : profile ? '<span class="status-dot amber"></span>Average not published for this code' : '<span class="status-dot gray"></span>Awaiting data';
  const latest=profile?.coverage?.latestPublished;
  const newerVariants=(profile?.relatedCodes??[]).filter(v=>latest && v.latest>latest);
  const coverageHint=latest ? `<span class="last-coverage">Through ${escapeHTML(latest)}${newerVariants.length ? ` · newer ${escapeHTML(newerVariants.map(x=>x.course).join('/'))} codes` : ''}</span>` : '';
  const section=c.sections.length ? ` · Section${c.sections.length>1?'s':''} ${escapeHTML(c.sections.join(', '))}` : '';
  const { latest: last, recorded }=latestTermSummary(profile);

  if (!standalone) {
    const options=plannerEntry(key);
    const grade=options.fixedGrade==null?'':String(options.fixedGrade);
    const latest=profile?.history?.at(-1);
    return `<article class="lineup-course lineup-row" data-key="${escapeHTML(key)}">
  <div class="lineup-heading"><div class="course-title-block"><strong><a href="${escapeHTML(courseUrl(c))}">${escapeHTML(courseLabel(c))}</a></strong><small title="${escapeHTML(profile?.title||'')}">${escapeHTML(profile?.title||'Historical course overview')}${section}</small><small class="lineup-record">${error||pending||profile?.average==null?status:escapeHTML(latest?.yearsession||'—')}</small></div></div>
  <div class="lineup-mean"><span class="row-field-label">Recent mean</span><strong>${pending?'···':fmtPercent(profile?.average5)}</strong>${pending?'':gpaNote(profile?.average5,true)}</div>
  <label class="lineup-cell"><span class="row-field-label">Credits</span><input data-inline-credits="${escapeHTML(key)}" aria-label="Credits for ${escapeHTML(courseLabel(c))}" type="number" min="0.5" max="18" step="0.5" value="${options.credits}"/></label>
  <label class="lineup-cell"><span class="row-field-label">Grade %</span><input data-inline-grade="${escapeHTML(key)}" aria-label="Grade percentage for ${escapeHTML(courseLabel(c))}" type="number" min="0" max="100" step="0.1" placeholder="Auto" value="${grade}"/></label>
  <label class="lineup-done"><span class="row-field-label">Done</span><input aria-label="Completed ${escapeHTML(courseLabel(c))}" data-inline-complete="${escapeHTML(key)}" type="checkbox" ${options.completed?'checked':''}/></label>
  <div class="lineup-actions"><details class="course-row-menu"><summary aria-label="Actions for ${escapeHTML(courseLabel(c))}">⋯</summary><div class="course-row-menu-content">${options.fixedGrade!=null?`<button type="button" class="lineup-reset" data-inline-reset="${escapeHTML(key)}" aria-label="Reset grade for ${escapeHTML(courseLabel(c))}">Reset</button>`:""}<label class="compare-label"><input type="checkbox" data-select="${escapeHTML(key)}" ${selected.has(key)?'checked':''}/> Compare</label><button class="lineup-swap-button" data-swap-start="${escapeHTML(key)}" type="button">Swap</button><button class="remove-course" data-remove="${escapeHTML(key)}" type="button" aria-label="Remove ${escapeHTML(courseLabel(c))}">Remove</button></div></details></div>
  
</article>`;
  }

  const teaching=profile?.teachingTeam?.length ? profile.teachingTeam.slice(0,8).map(p=>`<span class="educator-chip">${escapeHTML(p.name)}</span>`).join('') : '<span class="notice-text">No teaching team listed.</span>';
  const related=profile?.relatedCodes?.length ? `<div class="detail-heading">Related course codes</div><div class="variant-strip">${profile.relatedCodes.map(x=>`<button type="button" class="variant-code" data-related="${escapeHTML(c.subject+' '+x.course)}">${escapeHTML(c.subject+' '+x.course)} · through ${escapeHTML(x.latest)}</button>`).join('')}</div><p class="detail-copy">Suffix course codes are distinct registrations.</p>` : '';
  const sections=(profile?.recentSections ?? []).slice().sort((a,b)=>b.yearsession.localeCompare(a.yearsession)||a.section.localeCompare(b.section)).slice(0,20);
  const sectionTable=sections.length ? `<div class="section-evidence"><table><thead><tr><th>Session</th><th>Section</th><th>Mean</th><th>Students</th><th>High / low</th><th>Educator(s)</th></tr></thead><tbody>${sections.map(x=>`<tr><td>${escapeHTML(x.yearsession)}</td><td>${escapeHTML(x.section)}</td><td>${fmtPercent(x.average)}</td><td>${fmtCount(x.reported)}</td><td>${fmtPercent(x.high)} / ${fmtPercent(x.low)}</td><td>${escapeHTML(x.educators.join('; ')||'Not listed')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="notice-text">No historical section records available.</p>';
  const partial=profile?.coverage?.partialYearsessions??0;
  const warnings=partial ? `<div class="data-warning">${partial} recorded term${partial===1?'':'s'} contain unpublished section averages; term means use only available entries.</div>` : '';
  const details=`<div class="course-detail">
    ${currentView("course")==="instructors"?renderInstructorComparison(profile,key):""}
    ${currentView("course")==="grades"?renderDistribution(profile,key):""}
    ${currentView("course")==="history"?`${renderCourseTrend(profile)}
    <section class="historical-stat-summary" id="more-historical-stats" aria-label="Historical course-average extremes"><div class="section-stats-title"><h4>Highest and lowest course-term averages</h4><span>Across published academic sessions</span></div><div class="secondary-stat-grid"><div><span>Highest course-term mean</span><strong>${fmtPercent(profile?.high)}</strong>${gpaNote(profile?.high)}</div><div><span>Lowest course-term mean</span><strong>${fmtPercent(profile?.low)}</strong>${gpaNote(profile?.low)}</div></div></section>
    ${warnings}${related}
    <details class="detail-collapse" open><summary>Historical sections (up to 20 shown)</summary>${sectionTable}<p class="detail-copy">Historical section identifiers and teaching assignments may differ today.</p></details>
    <details class="detail-collapse"><summary>Recorded teaching team</summary><div class="educator-list">${teaching}</div></details>
    <p class="detail-copy">Data source: ${escapeHTML(profile?.source?.stats||'unavailable')}. ${profile?.coverage?.yearsessions??0} terms with published averages. Suppressed grade bins are never estimated. <a href="${UBC_GPA_SOURCE}" target="_blank" rel="noopener noreferrer">UBC 4.33 conversion source ↗</a>.</p>`:""}
  </div>`;
  return `<article class="course-item standalone-course" data-key="${escapeHTML(key)}">
    <div class="course-head"><div class="course-title-block"><strong>${escapeHTML(courseLabel(c))}</strong><small>${escapeHTML(profile?.title||'Historical course overview')}${section}</small></div>${bookmarkButton(c)}<button class="outline-btn add-explored" type="button" data-add-explored="${escapeHTML(key)}">+ My Classes</button></div>
    <div class="course-data-availability">${error||pending||profile?.average==null?status:""}${newerVariants.length||currentView('course')==='history'?coverageHint:''}</div>
    ${currentView('course')==='grades'?gradeSummary(profile):currentView('course')==='history'?renderCourseOverview(profile):''}
    <nav class="view-tabs" aria-label="Course report views">${[["grades","Grades"],["instructors","Instructors"],["history","History"]].map(([v,label])=>`<a href="${escapeHTML(viewHref("course",v))}" data-course-view="${v}" ${currentView("course")===v?'aria-current="page"':""}>${label}</a>`).join("")}</nav>
    ${details}
  </article>`;
}

function renderComparison() {
  const subset = courses.filter(c => selected.has(courseKey(c)));
  if (!subset.length) { $('comparePanel').hidden = true; return; }
  const targetField = $('compareTargetGrade');
  const rawTarget = Number(targetField?.value);
  const targetGrade = targetField?.value.trim() && Number.isFinite(rawTarget) && rawTarget >= 0 && rawTarget <= 100 ? rawTarget : 80;
  const stats = subset.map(c => courseComparison(profiles.get(courseKey(c)), targetGrade));
  const cell = (item, html) => item ? html(item) : '<span class="compare-unavailable">—</span>';
  const datum = (value, detail = '') => `<span class="compare-number">${fmtPercent(value)}</span>${detail ? `<small>${escapeHTML(detail)}</small>` : ''}`;
  const quartile = (item, field) => cell(item, x => datum(x.quartiles[field],
    x.quartiles[field] == null ? 'Unavailable' : `${x.quartiles.methods?.[field] === 'published section' ? 'Published section' : '≈ Grade bands'} · ${x.quartiles.term || 'unknown term'}`));
  const row = (title, render, hint = '') => `<tr><th scope="row">${title}${hint ? `<small>${escapeHTML(hint)}</small>` : ''}</th>${stats.map(x => `<td>${cell(x, render)}</td>`).join('')}</tr>`;
  const group = label => `<tr class="compare-group"><th scope="rowgroup" colspan="${stats.length + 1}">${label}</th></tr>`;
  const standing = item => {
    const p = item.standing;
    if (!p) return `<span class="compare-unavailable">—</span><small>No complete published grade distribution</small>`;
    const isApprox = !p.exact;
    const value = `${isApprox ? '≈' : ''}${rankText(p.percentBelow)}%`;
    const range = isApprox ? `Possible range: ${rankText(p.lowerBound)}–${rankText(p.upperBound)}%` : 'Exact from published counts and grade limits';
    return `<strong class="compare-percentile">${value}</strong><small>of published grades below ${targetGrade}%</small><small>${escapeHTML(p.session)} · n=${p.sampleSize.toLocaleString()} · ${range}</small>`;
  };
  const html = `<table class="comparison-table comparison-table-rich"><thead><tr><th scope="col">Metric</th>${subset.map(c => `<th scope="col">${escapeHTML(courseLabel(c))}</th>`).join('')}</tr></thead><tbody>
    ${group('Course averages')}
    ${row('Recent 5-year average', x => datum(x.average5)+gpaNote(x.average5))}
    ${row('Latest published term average', x => datum(x.latestMean, x.latestMeanTerm || 'No published term')+gpaNote(x.latestMean))}
    ${row('Historical average', x => datum(x.average)+gpaNote(x.average))}
    ${group('Typical student grade')}
    ${row('Median grade (50th percentile)', x => quartile(x, 'median'), 'Published for single sections; otherwise estimated from complete grade bands')}
    ${row('25th-percentile grade', x => quartile(x, 'p25'))}
    ${row('75th-percentile grade', x => quartile(x, 'p75'))}
    ${row(`Standing at ${targetGrade}%`, standing, 'How many historical students scored BELOW this grade?')}
    ${row('Students in most recent term', x => `<span class="compare-number">${x.latestStudents == null ? '—' : `${x.latestStudentsPartial ? '≥' : ''}${x.latestStudents.toLocaleString()}`}</span><small>${escapeHTML(x.latestTerm || '—')} · ${escapeHTML(x.latestStudentsKind || 'No student count')}</small>`)}
    ${group('Historical extremes')}
    ${row('Highest / lowest individual mark', x => `<span class="compare-number">${fmtPercent(x.highestMark)} / ${fmtPercent(x.lowestMark)}</span>`)}
    ${row('Highest / lowest term mean', x => `<span class="compare-number">${fmtPercent(x.highestCourseMean)} / ${fmtPercent(x.lowestCourseMean)}</span>`)}
  </tbody></table>`;
  $('comparisonTable').innerHTML = html;
}

$('compareTargetGrade').addEventListener('input', () => {
  if (!$('comparePanel').hidden) renderComparison();
});

$('lineupSelect').addEventListener('change',e=>activateLineup(e.target.value));
$('newLineup').addEventListener('click',()=>{
  if(lineups.length>=MAX_LINEUPS)return;
  const id=`option-${Date.now().toString(36)}-${lineups.length}`;
  save();
  lineups.push(makeLineup(id,`Semester ${lineups.length+1}`));
  activateLineup(id);
});
$('duplicateLineup').addEventListener('click',()=>{
  if(lineups.length>=MAX_LINEUPS)return;
  save();
  const current=lineups.find(x=>x.id===activeLineupId);
  const id=`copy-${Date.now().toString(36)}-${lineups.length}`;
  lineups.push(makeLineup(id,`${current.name} (copy)`,courses,plannerSettings));
  activateLineup(id);
});
$('renameLineup').addEventListener('click',()=>{
  const current=lineups.find(x=>x.id===activeLineupId);
  const name=window.prompt('Rename this saved lineup:',current?.name||'My semester');
  if(name===null)return;
  if(!name.trim()){message('Enter a name for your lineup.',true);return;}
  current.name=name.trim().slice(0,55);
  save();render();
});
$('deleteLineup').addEventListener('click',()=>{
  if(lineups.length<2)return;
  const current=lineups.find(x=>x.id===activeLineupId);
  if(!window.confirm(`Delete "${current.name}" from this browser? This cannot be undone.`))return;
  lineups=lineups.filter(x=>x.id!==activeLineupId);
  activeLineupId='__pending__';
  activateLineup(lineups[0].id);
});
function lineupDisplay(c) {return c?escapeHTML(courseLabel(c)):'—';}
function renderSwapPanel() {
  const panel=$('swapPanel');
  if(!panel)return;
  if(!swapDraft){panel.hidden=true;panel.innerHTML='';return;}
  const original=courses.find(x=>courseKey(x)===swapDraft.original);
  if(!original){swapDraft=null;panel.hidden=true;panel.innerHTML='';return;}
  panel.hidden=false;
  const replacement=swapDraft.replacement;
  const oldProfile=profiles.get(swapDraft.original);
  const newProfile=replacement?profiles.get(courseKey(replacement)):null;
  const originalPassport=coursePassport(oldProfile);
  const newPassport=coursePassport(newProfile);
  const oldBaseline=historicSemesterBaseline(courses,profiles,plannerSettings.entries);
  let newBaseline=null;
  if(replacement){
    try {
      const updated=swapCourse(courses,swapDraft.original,replacement);
      const options=structuredClone(plannerSettings.entries);
      delete options[swapDraft.original];
      newBaseline=historicSemesterBaseline(updated,profiles,options);
    }catch {/* invalid pair should be displayed as an error */}
  }
  const metric=(label,from,to,note='')=>`<div class="swap-metric-row"><span>${label}</span><strong>${from}</strong><span class="swap-arrow">→</span><strong>${to}</strong>${note?`<small>${note}</small>`:''}</div>`;
  const avg=p=>fmtPercent(p?.average5??p?.average);
  const med=p=>p?.median==null?'—':`${p.medianSource==='estimated from grade bands'?'≈':''}${fmtPercent(p.median)}`;
  const attain=p=>p?.thresholds[85]?`${p.thresholds[85].atOrAbove.toFixed(1)}%`:'—';
  panel.innerHTML=`<div class="swap-heading"><div><span class="section-index">COURSE SWAP PREVIEW</span><h3>${lineupDisplay(original)} <span>↔</span> ${lineupDisplay(replacement)}</h3></div><button class="icon-btn" data-swap-close type="button" aria-label="Close swap preview">✕</button></div>
    <p class="swap-intro">Compare published grading histories without changing your saved lineup. This is not a course equivalency or a personal grade prediction.</p>
    <form id="swapForm" class="swap-search"><label for="swapCode">Try an alternative course</label><input id="swapCode" list="swapSuggestions" autocomplete="off" placeholder="e.g. MATH 253" value="${escapeHTML(replacement?courseLabel(replacement):'')}" required/><datalist id="swapSuggestions"></datalist><button class="btn-solid" type="submit">Preview course →</button></form>
    ${swapDraft.status?`<p class="swap-status${swapDraft.error?' error':''}" role="status">${escapeHTML(swapDraft.status)}</p>`:''}
    ${replacement&&!swapDraft.loading&&!swapDraft.error?`<div class="swap-metrics">
      <div class="swap-metric-head"><span>Historical metric</span><span>${lineupDisplay(original)}</span><span></span><span>${lineupDisplay(replacement)}</span></div>
      ${metric('Recent historical mean',avg(oldProfile),avg(newProfile))}
      ${metric('Median grade',med(originalPassport),med(newPassport))}
      ${metric('Recorded grades ≥85%',attain(originalPassport),attain(newPassport),'Complete published bands only')}
      ${metric('Credit-weighted semester baseline',fmtPercent(oldBaseline),fmtPercent(newBaseline),'All courses must have published means')}
    </div><p class="swap-foot">Distribution source terms: ${escapeHTML(originalPassport?.term||'unknown')} (current) and ${escapeHTML(newPassport?.term||'unknown')} (alternative). A dash means unavailable. Replacement credits default to 3 until you enter the correct value in Grade Goals.</p>
    <div class="swap-actions"><button type="button" class="outline-btn" data-swap-close>Keep current</button><button type="button" class="btn-solid" data-swap-apply>Apply swap</button></div>`:''}`;
}
function beginSwap(key) {
  swapDraft={original:key,replacement:null,status:'',error:false};
  renderSwapPanel();
  $('swapPanel').scrollIntoView({behavior:'smooth',block:'center'});
  $('swapCode')?.focus({preventScroll:true});
}
async function previewSwap(raw) {
  if(!swapDraft)return;
  const candidate=parseSchedule(raw,$('campusSelect').value)[0];
  if(!candidate){swapDraft.status='Enter a valid course code such as CPSC 210.';swapDraft.error=true;renderSwapPanel();return;}
  try{swapCourse(courses,swapDraft.original,candidate);}
  catch(err){swapDraft.status=err.message;swapDraft.error=true;renderSwapPanel();return;}
  swapDraft.replacement=candidate;
  swapDraft.previewToken=(swapDraft.previewToken||0)+1;
  const draft=swapDraft, token=draft.previewToken;
  const key=courseKey(candidate);
  swapDraft.status='Loading historical data…';swapDraft.error=false;swapDraft.loading=true;
  renderSwapPanel();
  if(!profiles.has(key)) {
    try{
      const params=new URLSearchParams({campus:candidate.campus,subject:candidate.subject,course:candidate.course});
      const response=await fetch(`/api/course?${params}`);
      const body=await response.json();
      if(!response.ok)throw Error(body.error||`HTTP ${response.status}`);
      profiles.set(key,normalizeProfile(body));
      if(!profiles.get(key))throw Error('No historical course profile was returned');
    }catch(err){if(swapDraft===draft && draft.previewToken===token){swapDraft.status=`Historical data could not load: ${err.message}`;swapDraft.error=true;swapDraft.loading=false;renderSwapPanel();}return;}
  }
  if(swapDraft!==draft || draft.previewToken!==token)return; // A newer preview, cancellation, or lineup switch won.
  swapDraft.loading=false;
  swapDraft.status='Preview only — your actual lineup is unchanged.';
  renderSwapPanel();
}
$('courseCards').addEventListener('click',e=>{
  const key=e.target.closest('[data-swap-start]')?.dataset.swapStart;
  if(key)beginSwap(key);
});
$('swapPanel').addEventListener('click',e=>{
  if(e.target.closest('[data-swap-close]')){swapDraft=null;renderSwapPanel();return;}
  if(!e.target.closest('[data-swap-apply]')||!swapDraft?.replacement||swapDraft.error||swapDraft.loading)return;
  try{
    const next=swapCourse(courses,swapDraft.original,swapDraft.replacement);
    undoSwap={courses:structuredClone(courses),planner:structuredClone(plannerSettings),lineupId:activeLineupId};
    const old=swapDraft.original;
    courses=next;delete plannerSettings.entries[old];
    selected.clear();swapDraft=null;save();render();refreshAll();
    $('undoSwapNotice').hidden=false;
    $('undoSwapStatus').textContent='Swap applied to this saved lineup.';
  }catch(err){swapDraft.status=err.message;swapDraft.error=true;renderSwapPanel();}
});
$('swapPanel').addEventListener('submit',e=>{
  if(e.target.id!=='swapForm')return;
  e.preventDefault();previewSwap($('swapCode').value);
});
$('swapPanel').addEventListener('input',e=>{
  if(e.target.id!=='swapCode')return;
  clearTimeout(swapSuggestionDelay);const q=e.target.value.trim();
  if(q.length<2)return;
  const request=++swapSuggestionRequest;
  swapSuggestionDelay=setTimeout(async()=>{
    try{
      const url=`/api/catalog?${new URLSearchParams({campus:$('campusSelect').value,q,sort:'name'})}`;
      const response=await fetch(url);if(!response.ok)return;
      const data=await response.json();
      if(request!==swapSuggestionRequest)return;
      const list=$('swapSuggestions');if(!list)return;
      list.innerHTML=data.results.map(x=>`<option value="${escapeHTML(`${x.subject} ${x.course}`)}" label="${escapeHTML(x.title||'Course')}"></option>`).join('');
    }catch{/* search suggestions are optional, direct entry still works */}
  },200);
});
$('undoSwapButton').addEventListener('click',()=>{
  if(!undoSwap||undoSwap.lineupId!==activeLineupId)return;
  courses=normalizeSavedCourses(undoSwap.courses);
  plannerSettings=structuredClone(undoSwap.planner);
  undoSwap=null;swapDraft=null;
  $('undoSwapNotice').hidden=true;
  selected.clear();save();render();refreshAll();
});

$('importToggle').addEventListener('click',()=>{importOpen=!importOpen;render();if(importOpen){$('workspaceFeedback').textContent='';$('scheduleInput').focus();}});
$('importButton').addEventListener('click', () => {
  const parsed = parseSchedule($('scheduleInput').value, $('campusSelect').value);
  if (!parsed.length) { message('No course codes found. Try a list like “CPEN_V 221” or “MATH 100”.', true); return; }
  const added = addCourses(parsed);
  $('scheduleInput').value = ''; // Discard potentially private raw Workday text after parsing.
  message(`Found ${parsed.length} courses · ${added} new. Only course codes are kept locally.`);
});
$('scheduleFile').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = '';
  $('fileName').textContent = file.name;
  try {
    if (/\.xlsx$/i.test(file.name)) {
      // Parse locally: never upload a Workday spreadsheet or retain personal columns.
      const {parseWorkdayXlsx}=await import('../lib/workday-xlsx.mjs');
      const parsed = await parseWorkdayXlsx(file, $('campusSelect').value);
      if (!parsed.length) {
        message('No UBC course codes were found in this Excel export. Confirm it includes course identifiers such as CPSC_V 110 or MATH 100, or paste the course list instead.', true);
        return;
      }
      const display = parsed.flatMap(c => c.sections.length
        ? c.sections.map(section => `${c.subject}_${c.campus === 'UBCO' ? 'O' : 'V'} ${c.course} - ${section}`)
        : [`${c.subject}_${c.campus === 'UBCO' ? 'O' : 'V'} ${c.course}`]);
      $('scheduleInput').value = display.join('\n');
      message(`Found ${parsed.length} course${parsed.length === 1 ? '' : 's'} in your Excel workbook. Review the codes above, then click “Find my courses”. Only course codes and sections were extracted.`);
      return;
    }
    if (!/\.(txt|csv|ics|html?)$/i.test(file.name)) throw new Error('Please choose a .xlsx, .txt, .csv, .ics or .html file.');
    if (file.size > 100_000) throw new Error('Text exports must be under 100 KB.');
    $('scheduleInput').value = await file.text();
    message('File read locally. Select “Find my courses” to import.');
  } catch (error) {
    $('scheduleInput').value = '';
    message(error?.message || 'Could not read this Excel export. Please try again or paste the courses.', true);
  }
});
let manualSearchRequest=0;
$('manualForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const out=$('inlineCourseMessage'), button=$('addButton');
  const raw=$('manualCode').value.trim();
  // A manually entered compact code (e.g. CPEN221A) should use the same
  // exact-catalog validation as a code entered with a space.
  const compact=raw.match(/^([A-Za-z]{2,6})\s*([0-9]{3}[A-Za-z]?)$/);
  const parsed=parseSchedule(compact?`${compact[1]} ${compact[2]}`:raw,$('campusSelect').value);
  const request=++manualSearchRequest;
  if(!parsed.length){out.textContent='Enter a course code such as CPEN 221A.';return;}
  if(parsed.length>8){out.textContent='Add up to eight course codes at a time, or import your Workday schedule.';return;}
  button.disabled=true;out.textContent='Checking the historical catalog…';
  const accepted=[], rejected=[];
  try{
    for(const course of parsed){
      const response=await fetch(`/api/course-search?${new URLSearchParams({campus:course.campus,q:`${course.subject} ${course.course}`})}`);
      if(!response.ok)throw Error('The course catalog is unavailable. Use Workday import or try again later.');
      const result=await response.json();
      if(request!==manualSearchRequest)return;
      if(result.found && result.course && courseKey(result.course)===courseKey(course)) accepted.push(course);
      else rejected.push({course,suggestions:result.suggestions||[]});
    }
    if(accepted.length){addCourses(accepted);$('manualCode').value='';}
    if(rejected.length){
      out.innerHTML=`<strong>${rejected.map(x=>escapeHTML(courseLabel(x.course))).join(', ')}: not found in the local historical catalog.</strong><span> Check the code or choose a match:</span>${rejected.flatMap(item=>item.suggestions.slice(0,3)).slice(0,6).map(c=>`<button type="button" class="manual-suggestion" data-manual-suggestion="${escapeHTML(`${c.campus}:${c.subject}:${c.course}`)}">${escapeHTML(c.subject)} ${escapeHTML(c.course)} · ${escapeHTML(c.instructor||c.title||'Course title unavailable')}</button>`).join('')}`;
    } else out.textContent=`${accepted.length} course${accepted.length===1?'':'s'} added.`;
  }catch(err){if(request===manualSearchRequest)out.textContent=err.message||'Could not verify this course right now.';}
  finally{if(request===manualSearchRequest)button.disabled=false;}
});
$('inlineCourseMessage').addEventListener('click',e=>{
  const raw=e.target.closest('[data-manual-suggestion]')?.dataset.manualSuggestion;
  if(!raw)return;
  const [campus,subject,course]=raw.split(':');
  if(validApiPath(campus,subject,course)){
    addCourses([{campus,subject,course,sections:[]}]);
    $('manualCode').value='';$('inlineCourseMessage').textContent=`${subject} ${course} added.`;
  }
});
$('clearButton').addEventListener('click', () => {
  courses = []; selected.clear(); expanded.clear(); errors.clear(); swapDraft=null;undoSwap=null; exampleMode = false; save(); render(); message('Local lineup cleared.');
});
$('exampleButton').addEventListener('click', () => {
  exampleMode = true;
  addCourses(parseSchedule('CPSC_V 110\nMATH_V 100\nCPEN_V 221\nCHEM_V 121', 'UBCV'));
  message('Example course codes added. All grade metrics are fetched live; none are sample numbers.');
});
$('sortSelect').addEventListener('change', render);
$('courseCards').addEventListener('click', e => {
  const remove = e.target.closest('[data-remove]')?.dataset.remove;
  if (remove) { courses = courses.filter(c => courseKey(c) !== remove); selected.delete(remove); expanded.delete(remove); profiles.delete(remove); errors.delete(remove); save(); render(); return; }
  const related = e.target.closest('[data-related]')?.dataset.related;
  if (related) { addCourses(parseSchedule(related, $('campusSelect').value)); message(`${related} added from related historical codes.`); return; }
  const expand = e.target.closest('[data-expand]')?.dataset.expand;
  if (expand) { expanded.has(expand) ? expanded.delete(expand) : expanded.add(expand); render(); }
});
$('courseCards').addEventListener('change',e=>{
  const input=e.target;
  const key=input.dataset.inlineCredits || input.dataset.inlineGrade || input.dataset.inlineComplete;
  if(!key)return;
  const current=plannerEntry(key);
  if(input.dataset.inlineCredits){const credits=Number(input.value);if(validCredits(credits))updatePlanner(key,{credits});else render();return;}
  if(input.dataset.inlineGrade){
    if(!input.value.trim()){updatePlanner(key,{fixedGrade:null,completed:false});return;}
    const grade=Number(input.value);
    if(validGrade(grade))updatePlanner(key,{fixedGrade:grade});else render();
    return;
  }
  if(input.dataset.inlineComplete){
    if(input.checked&&current.fixedGrade==null){
      input.checked=false;
      $('inlineCourseMessage').textContent='Enter the final grade for this course before marking it completed.';
      return;
    }
    updatePlanner(key,{completed:input.checked});$('inlineCourseMessage').textContent='';
  }
});
$('courseCards').addEventListener('click',e=>{
  const key=e.target.closest('[data-inline-reset]')?.dataset.inlineReset;
  if(key)updatePlanner(key,{fixedGrade:null,completed:false});
});
$('courseCards').addEventListener('change', e => {
  const key = e.target.dataset.select;
  if (!key) return;
  if (e.target.checked && selected.size < 4) selected.add(key);
  else if (!e.target.checked) selected.delete(key);
  else { message('Select up to four courses to compare.', true); }
  render();
});
$('resetCompare').addEventListener('click', () => { selected.clear(); $('comparePanel').hidden = true; render(); });
$('showCompare').addEventListener('click', () => { $('comparePanel').hidden = false; renderComparison(); $('comparePanel').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
$('closeCompare').addEventListener('click', () => { $('comparePanel').hidden = true; });
// The initial render is delayed until all helper functions and const bindings
// have initialized. My Classes may already contain saved courses; rendering
// the planner here previously threw a temporal-dead-zone ReferenceError.

// Local dataset transparency: prefer the newest source per year-session. Never
// treat a missing source year as proof a course did not run that year.
let coverage = null;
function renderCoverage() {
  if (!coverage) return;
  const campus = $('coverageCampus').value;
  const ranked = { 'pair-reports':1, 'tableau-dashboard':2, 'tableau-dashboard-v2':3 };
  const bySession = new Map();
  for (const r of coverage.sessions) {
    if (r.campus !== campus) continue;
    if (!bySession.has(r.yearsession) || ranked[r.source] > ranked[bySession.get(r.yearsession).source]) bySession.set(r.yearsession, r);
  }
  const all = [...bySession.values()].sort((a,b)=>b.yearsession.localeCompare(a.yearsession));
  const visible = all.slice(0, 14);
  const latest = all[0];
  const meta = coverage.metadata || {};
  $('coverageMetrics').innerHTML=[['Indexed courses',meta.indexedCourses],['Imported rows',meta.inputRows],['Courses with averages',meta.coursesWithAnyPublishedAverage],['Latest session',latest?.yearsession]].map(([label,value])=>`<div><small>${label}</small><strong>${typeof value==='number'?value.toLocaleString():escapeHTML(value||'—')}</strong></div>`).join('');
  $('coverageSummary').textContent = `${Number(meta.indexedCourses ?? 0).toLocaleString()} catalogued course codes across both campuses · ${Number(meta.rowsWithPublishedAverage ?? 0).toLocaleString()} raw records with averages · ${campus === 'UBCV' ? 'Vancouver' : 'Okanagan'}: ${all.length} recorded sessions (${all.at(-1)?.yearsession || '—'}–${latest?.yearsession || '—'})`;
  $('coverageTable').innerHTML = `<table class="coverage-table"><thead><tr><th>Academic session</th><th>Source vintage</th><th>Course codes</th><th>Published averages / rows</th><th>Coverage of row averages</th></tr></thead><tbody>${visible.map(r => { const pct = r.rows ? r.publishedAverages/r.rows*100 : 0; return `<tr><td><strong>${escapeHTML(r.yearsession)}</strong></td><td>${escapeHTML(r.source.replace('tableau-dashboard-v2','Tableau v2').replace('tableau-dashboard','Tableau v1').replace('pair-reports','PAIR'))}</td><td>${r.courses.toLocaleString()}</td><td>${r.publishedAverages.toLocaleString()} / ${r.rows.toLocaleString()}</td><td><div class="coverage-bar" aria-label="${pct.toFixed(1)} percent of source rows have published averages"><span style="width:${pct.toFixed(1)}%"></span></div><small>${pct.toFixed(1)}%</small></td></tr>`; }).join('')}</tbody></table>`;
}
$('coverageCampus').addEventListener('change',renderCoverage);
if (page === 'data') fetch('/api/coverage').then(async r => { if(!r.ok) throw new Error('No local dataset has been imported.'); return r.json(); }).then(data=>{coverage=data;renderCoverage();}).catch(err=>{ $('coverageSummary').textContent = `${err.message} Import the raw ZIP to see data coverage.`; });

// The catalog is a real search over the locally indexed archive (not a four-tile shortlist).
function courseSuggestionLinks(suggestions) {
  if(!suggestions?.length)return '';
  return `<div class="course-suggestion-heading">Did you mean one of these?</div><div class="course-suggestions">${suggestions.map(c=>`<a class="course-suggestion" href="${escapeHTML(courseUrl(c))}"><strong>${escapeHTML(courseLabel(c))}</strong><small>${escapeHTML(c.campus==='UBCO'?'UBC Okanagan':'UBC Vancouver')} · ${escapeHTML(c.title||'View course report')}</small></a>`).join('')}</div>`;
}
async function fetchDedicated(c) {
  const key = courseKey(c);
  if (profiles.has(key) || loading.has(key)) return;
  loading.add(key);
  renderDedicated();
  try {
    const query = new URLSearchParams({ campus: c.campus, subject: c.subject, course: c.course });
    const response = await fetch(`/api/course?${query}`);
    const body = await response.json();
    if(!response.ok){
      if(response.status===404){
        dedicatedNotFound=true;
        try{
          const suggest=await fetch(`/api/course-search?${new URLSearchParams({campus:c.campus,q:`${c.subject} ${c.course}`})}`);
          if(suggest.ok)dedicatedSuggestions=(await suggest.json()).suggestions||[];
        }catch{/* Suggestions are optional; the not-found state still works. */}
      }
      throw new Error(body.error || `HTTP ${response.status}`);
    }
    profiles.set(key, normalizeProfile(body));
    errors.delete(key);
    dedicatedNotFound=false;
  } catch (err) { errors.set(key, err.message); }
  finally { loading.delete(key); renderDedicated(); }
}
function creditLabel(credits) {
  return credits ? `${credits} ${credits==='1'?'credit':'credits'}` : '';
}

$('courseInfo').addEventListener('click', () => {
  const c = detailedCourse;
  const profile = profiles.get(courseKey(c));
  const entry = profile.calendar ?? profile.relatedCalendar;
  const reference = profile.relatedCalendar;
  const notice = reference ? `<p class="calendar-note">UBC lists ${escapeHTML(c.subject)} ${escapeHTML(reference.number)}. Confirm credits and requirements for ${escapeHTML(courseLabel(c))} separately.</p>` : '';
  const campus = c.campus === 'UBCO' ? 'okanagan' : 'vancouver';
  const base = `https://${campus}.calendar.ubc.ca/course-descriptions/`;
  const source = entry ? base+'subject/'+(c.subject+c.campus.at(-1)).toLowerCase() : base+'courses-subject';
  $('calendarTitle').textContent = courseLabel(c) + ' · Course details';
  const details = entry ? [
    ['Prerequisites', entry.prerequisites || 'None listed in the course entry'],
    ['Corequisites', entry.corequisites],
    ['Credit exclusions', entry.exclusions],
    ['Equivalents', entry.equivalents],
    ['Offered by', entry.unit],
    ['Description', entry.description],
    ['Notes', entry.notes]
  ] : [];
  $('calendarContent').innerHTML = (entry ? `
    <h3>${escapeHTML(entry.title)}</h3>${notice}
    <p class="credit-label">${escapeHTML(creditLabel(entry.credits))}</p>
    <dl>${details.filter(([,value])=>value).map(([label,value])=>
      `<dt>${label}</dt><dd>${escapeHTML(value)}</dd>`).join('')}</dl>
    <p class="calendar-note">Check program requirements and section restrictions before registering.</p>`
    : '<p>Coursewise has historical grades for this course, but no matching Calendar entry is available. Check UBC for credits and prerequisites.</p>') +
    `<div class="calendar-source"><a href="${source}" target="_blank" rel="noopener noreferrer">UBC Academic Calendar ↗</a>
    ${entry?.checked ? `<span>Checked ${escapeHTML(entry.checked)}</span>` : ''}</div>`;
  $('calendarDialog').showModal();
});
$('calendarDialog').addEventListener('click', event => {
  const dialog = event.currentTarget;
  if(event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if(event.clientX < rect.left || event.clientX > rect.right ||
     event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
});

function renderDedicated() {
  if (page !== 'course' || !detailedCourse) return;
  const key = courseKey(detailedCourse), error = errors.get(key);
  const profile=profiles.get(key);
  if(!profile){
    $('courseViewStatus').hidden = Boolean(error);
    $('courseViewStatus').innerHTML = '<span>Loading historical grades…</span><span class="loading-skeleton" aria-hidden="true"></span>';
    $('courseView').innerHTML = error ? `<div class="course-not-found" role="status"><span class="section-index">${dedicatedNotFound?'NO COURSE MATCH':'REPORT UNAVAILABLE'}</span><h2>${dedicatedNotFound?'Course not found':'Could not load this course'}</h2><p>${dedicatedNotFound?`${escapeHTML(courseLabel(detailedCourse))} isn't in the available historical course catalog. Check the course code and campus.`:escapeHTML(error)}</p>${dedicatedNotFound?courseSuggestionLinks(dedicatedSuggestions):'<button class="outline-btn" data-retry-course type="button">Retry</button> '}<a class="outline-btn" href="/">Search another course →</a></div>` : '';
    document.title = `${courseLabel(detailedCourse)} · Coursewise`;
    return;
  }
  $('courseInfo').hidden=false;
  $('courseCredits').textContent=creditLabel(profile.calendar?.credits);
  $('courseCampus').textContent=detailedCourse.campus==='UBCO'?'UBC Okanagan':'UBC Vancouver';
  $('courseViewStatus').hidden = true;
  $('courseView').innerHTML = renderCourse(detailedCourse, true);
  if (window.location.hash === '#instructor-report') {
    const report = $('courseView').querySelector('#instructor-report');
    if (report) queueMicrotask(() => report.scrollIntoView?.({block:'start'}));
  }
  document.title = `${courseLabel(detailedCourse)} · Coursewise`;
}
async function browseCatalog() {
  const request = ++catalogRequest;
  catalogController?.abort();
  const controller=catalogController=new AbortController();
  const params = new URLSearchParams({ campus:$('browseCampus').value, subjectPrefix:$('browseSubject').value.trim().toUpperCase(), level:$('browseLevel').value, q:$('browseSearch').value.trim(), sort:$('browseSort').value, min85:$('browseMin85').value, recentComplete:$('browseRecentComplete').checked?'1':'', maxRange:$('browseMaxRange').value, page:String(catalogPage) });
  try{sessionStorage.setItem('coursewise:browse-state',params.toString())}catch{}
  document.querySelectorAll('[data-browse-sort]').forEach(b=>{b.classList.toggle('sort-active',b.dataset.browseSort===$('browseSort').value);b.setAttribute('aria-pressed',String(b.dataset.browseSort===$('browseSort').value))});
  updateFilterCount();
  $('catalogStatus').textContent = 'Searching courses…';
  try {
    const response = await fetch(`/api/catalog?${params}`,{signal:controller.signal});
    const data = await response.json();
    if (request !== catalogRequest) return;
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    catalogLast = data;
    $('browseSubjectOptions').innerHTML = data.subjects.map(s => `<option value="${escapeHTML(s)}"></option>`).join('');
    $('catalogStatus').textContent = `${data.total.toLocaleString()} matching courses · ${data.page}/${Math.max(1,Math.ceil(data.total/data.perPage))}`;
    $('catalogResults').innerHTML = data.results.length ? data.results.map(x => `<a href="${escapeHTML(courseUrl(x))}" class="catalog-card catalog-row"><strong class="catalog-code">${escapeHTML(x.subject)} ${escapeHTML(x.course)}</strong><span class="catalog-course-name">${escapeHTML(x.title||'Course title unavailable')}</span><span class="catalog-mean"><small class="row-field-label">All-time mean</small><b>${fmtPercent(x.average)}</b>${gpaNote(x.average,true)}</span><span class="catalog-attain"><small class="row-field-label">85%+</small><b>${x.attain85==null?'—':x.attain85.toFixed(1)+'%'}</b><small>${x.distributionTerm?escapeHTML(x.distributionTerm)+' · n='+fmtCount(x.distributionN):'No complete bands'}</small></span><span class="catalog-consistency"><small class="row-field-label">Term range</small>${x.consistencyRange==null?'—':x.consistencyRange.toFixed(1)+' pts'}</span><span class="catalog-meta"><small class="row-field-label">Latest term</small>${escapeHTML(x.latest||'—')}<small>${x.sessions} terms</small></span></a>`).join('') : '<div class="catalog-empty">No matching course in the local index. Try a different course code or campus.</div>';
    $('catalogPrev').disabled = data.page <= 1;
    $('catalogNext').disabled = data.page * data.perPage >= data.total;
  } catch(err) {
    if (request !== catalogRequest) return;
    $('catalogStatus').textContent = err.message;
    $('catalogResults').innerHTML = '<p class="notice-text">The catalog is temporarily unavailable. Try again shortly or search a course from the homepage.</p><button type="button" class="outline-btn" data-retry-catalog>Retry</button>';
    $('catalogPrev').disabled = $('catalogNext').disabled = true;
  }
}
$('catalogResults').addEventListener('click',e=>{if(e.target.closest('[data-retry-catalog]'))browseCatalog()});
document.querySelectorAll('[data-browse-sort]').forEach(button=>button.addEventListener('click',()=>{$('browseSort').value=button.dataset.browseSort;queueCatalog()}));
$('resetBrowse').addEventListener('click',()=>{for(const id of ['browseSearch','browseSubject','browseLevel','browseMin85','browseMaxRange'])$(id).value='';$('browseRecentComplete').checked=false;$('browseSort').value='recent';queueCatalog()});
function updateFilterCount(){ $('filterCount').textContent=[!!$('browseMin85').value,!!$('browseMaxRange').value,$('browseRecentComplete').checked].filter(Boolean).length||''; }
function queueCatalog() { recordUsage('browse_filter');catalogPage=1; updateFilterCount(); $('catalogStatus').textContent='Updating results…'; ++catalogRequest; catalogController?.abort(); clearTimeout(catalogDelay); catalogDelay=setTimeout(browseCatalog, 120); }
$('browseSearch').addEventListener('input',queueCatalog);
$('browseCampus').addEventListener('change',()=>{ $('browseSubject').value=''; queueCatalog(); });
$('browseSubject').addEventListener('input',queueCatalog);
$('browseLevel').addEventListener('change',queueCatalog);
$('browseSort').addEventListener('change',queueCatalog);
$('browseMin85').addEventListener('change',queueCatalog);
$('browseRecentComplete').addEventListener('change',queueCatalog);
$('browseMaxRange').addEventListener('change',queueCatalog);
$('catalogPrev').addEventListener('click',()=>{ if(catalogPage>1){catalogPage--;browseCatalog();} });
$('catalogNext').addEventListener('click',()=>{ if(catalogLast && catalogPage*catalogLast.perPage<catalogLast.total){catalogPage++;browseCatalog();} });
function changeDistributionFilter(event) {
  const target = event.target;
  const key = target.dataset.filterSession || target.dataset.filterSection;
  if (!key) return false;
  const current=distSelections.get(key)||{session:'',section:'ALL'};
  if(target.dataset.filterSession) {current.session=target.value;current.section='ALL';}
  else current.section=target.value;
  distSelections.set(key,current);
  if (page === 'course') renderDedicated(); else render();
  const control=document.querySelector(target.dataset.filterSession?'[data-filter-session]':'[data-filter-section]');control?.focus({preventScroll:true});
  return true;
}
$('courseCards').addEventListener('change',changeDistributionFilter);
$('courseView').addEventListener('change',changeDistributionFilter);
function updateInstructorPanel(event) {
  const input = event.target;
  const key = input.dataset.instructorPeriod || input.dataset.instructorSort || input.dataset.instructorQuery || input.dataset.instructorPick || input.dataset.instructorReportTerm || input.dataset.instructorSection || input.dataset.instructorChoice || input.dataset.instructorThreshold;
  if (!key || !detailedCourse || courseKey(detailedCourse) !== key) return false;
  const state = instructorSelections.get(key);
  if (!state) return false;
  if (input.dataset.instructorPeriod) { state.period=input.value; state.query=''; state.picks=[]; state.showCompare=false; }
  if (input.dataset.instructorChoice) state.picks[Number(input.dataset.slot)]=input.value;
  if (input.dataset.instructorThreshold) state.threshold=Number(input.value);
  if (input.dataset.instructorSort) state.sort=input.value;
  if (input.dataset.instructorQuery) state.query=input.value.slice(0,100);
  if (input.dataset.instructorPick) {
    if (input.checked && state.picks.length < 2 && !state.picks.includes(input.value)) state.picks.push(input.value);
    else if (!input.checked) state.picks=state.picks.filter(p=>p!==input.value);
    state.showCompare=state.picks.length===2;
    if(state.showCompare)recordUsage('instructor_compare');
  }
  if (input.dataset.instructorReportTerm) {state.reportTerm=input.value;state.reportSection='';}
  if (input.dataset.instructorSection) state.reportSection=input.value;
  const current = $('courseView').querySelector('#instructor-comparison');
  if (!current) return true;
  const profile=profiles.get(key);
  current.outerHTML=renderInstructorComparison(profile,key);
  if(input.dataset.instructorPick&&state.showCompare){
    const comparison=document.querySelector('#selected-instructor-comparison');
    comparison?.focus({preventScroll:true});
    comparison?.scrollIntoView({block:'nearest'});
  }else if (!input.dataset.instructorQuery) {
    const attr=Object.keys(input.dataset).find(k=>k.startsWith('instructor'));
    const controls=document.querySelectorAll('#instructor-comparison input, #instructor-comparison select');
    const next=[...controls].find(el=>el.dataset[attr]===key&&el.dataset.slot===input.dataset.slot&&(!input.dataset.instructorPick||el.value===input.value));
    next?.focus({preventScroll:true});
  }
  if (input.dataset.instructorQuery) {
    const field=$('courseView').querySelector('[data-instructor-query]');
    field?.focus();field?.setSelectionRange(state.query.length,state.query.length);
  }
  return true;
}
$('courseView').addEventListener('input',e=>{ if (updatePassportSlider(e)) return; if(e.target.dataset.instructorQuery)updateInstructorPanel(e); });
$('courseView').addEventListener('change',e=>{
   if(e.target.dataset.passportNumber){if(!e.target.value||!Number.isInteger(Number(e.target.value))||Number(e.target.value)<0||Number(e.target.value)>100)e.target.value=e.target.closest('.grade-controls').querySelector('input[type=range]').value;updatePassportSlider(e);return;}
  if(e.target.dataset.instructorSection || e.target.dataset.instructorChoice || e.target.dataset.instructorThreshold || e.target.dataset.instructorPeriod || e.target.dataset.instructorSort || e.target.dataset.instructorPick || e.target.dataset.instructorReportTerm)updateInstructorPanel(e);
});
$('courseView').addEventListener('click',e=>{
  if(e.target.closest('[data-retry-course]')&&detailedCourse){errors.delete(courseKey(detailedCourse));fetchDedicated(detailedCourse);return;}
  const sort=e.target.closest('[data-sort-instructor]');if(sort){const select=$('courseView').querySelector('[data-instructor-sort]');if(select){select.value=sort.dataset.sortInstructor;updateInstructorPanel({target:select});}return;}
  const mode=e.target.closest('[data-rank-mode]');
  if(mode && detailedCourse){
    const key=courseKey(detailedCourse);
    const state=(mode.closest('[data-individual]')?instructorSelections:distSelections).get(key);
    state.reverse=mode.dataset.rankMode==='Percentile';
    const panel=mode.closest('.distribution-panel');
    const individual=panel.hasAttribute('data-individual');
    const profile=profiles.get(key);
    const markup=individual?renderInstructorSectionReport(profile,key,state):renderDistribution(profile,key);
    const container=individual?mode.closest('#instructor-report'):panel;
    container.outerHTML=markup;
    $('courseView').querySelector('[data-rank-mode][aria-pressed=true]')?.focus({preventScroll:true});
    return;
  }
  if(e.target.closest('[data-start-compare]')||e.target.closest('[data-compare-with]')){
    const state=instructorSelections.get(courseKey(detailedCourse));
    if(state.reportName){
      state.picks=[state.reportName];state.period=state.reportTerm;state.reportName=null;state.query='';
      window.history.replaceState(null,'',viewHref('course','instructors'));
    }else if(state.picks.length)state.picks=[];
    else{
      const picks=$('courseView').querySelectorAll('[data-instructor-pick]');
      if(picks.length>=2){
        state.picks=[picks[0].value,picks[1].value];state.showCompare=true;
        recordUsage('instructor_compare');
      }else{
        $('courseView').querySelector('.compare-hint').textContent='Clear the name filter to compare';
        return;
      }
    }
    renderDedicated();return;
  }
  const openReport = e.target.closest('[data-instructor-report]') ||
    e.target.closest('.roster-table td:not(:first-child)')?.parentElement.querySelector('.roster-link');
  if (openReport && detailedCourse && openReport.dataset.instructorReport===courseKey(detailedCourse)) {
    const key=openReport.dataset.instructorReport;
    const state=instructorSelections.get(key);
    const report=instructorReport(profiles.get(key),openReport.dataset.instructorName,'all');
    if (state && report) {
      if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
      e.preventDefault?.();
      state.reportName=report.name;state.reportTerm=state.period;state.reportSection='';
      const current=$('courseView').querySelector('#instructor-comparison');
      if (current) current.outerHTML=renderInstructorComparison(profiles.get(key),key);
      window.history?.pushState?.({reportTerm:state.reportTerm},'',instructorUrl(detailedCourse,report.name));
      $('courseView').querySelector('#instructor-report')?.scrollIntoView?.({behavior:'smooth',block:'start'});
    }
    return;
  }
  const closeReport = e.target.closest('[data-instructor-close]')?.dataset.instructorClose;
  if (closeReport && detailedCourse && closeReport===courseKey(detailedCourse)) {
    const state=instructorSelections.get(closeReport);
    if(state){state.reportName=null;state.reportTerm='all';const current=$('courseView').querySelector('#instructor-comparison');if(current)current.outerHTML=renderInstructorComparison(profiles.get(closeReport),closeReport);window.history?.replaceState?.(null,'',viewHref('course','instructors'));}
    return;
  }
  const toggleCompare = e.target.closest('[data-instructor-toggle-compare]')?.dataset.instructorToggleCompare;
  if (toggleCompare && detailedCourse && toggleCompare===courseKey(detailedCourse)) {
    const state=instructorSelections.get(toggleCompare);
    if(state){state.showCompare=false;state.picks=[];const current=$('courseView').querySelector('#instructor-comparison');if(current)current.outerHTML=renderInstructorComparison(profiles.get(toggleCompare),toggleCompare);}
    return;
  }
  const more = e.target.closest('[data-instructor-more]')?.dataset.instructorMore;
  if (more && detailedCourse && more === courseKey(detailedCourse)) {
    const state=instructorSelections.get(more);if(state){state.showAll=!state.showAll;const current=$('courseView').querySelector('#instructor-comparison');if(current)current.outerHTML=renderInstructorComparison(profiles.get(more),more);}return;
  }
  const mark=e.target.closest('.save-mark');
  if(mark && detailedCourse){
    const {campus,subject,course}=detailedCourse;
    const rows=bookmarks(),others=rows.filter(c=>courseKey(c)!==courseKey(detailedCourse));
    writeLocal(bookmarkKey,rows.length===others.length?[{campus,subject,course},...others]:others);
    mark.outerHTML=bookmarkButton(detailedCourse);
    document.querySelector('.save-mark')?.focus();
    return;
  }
  const add=e.target.closest('[data-add-explored]')?.dataset.addExplored;
  if(add && detailedCourse) {
    const added=addCourses([structuredClone(detailedCourse)]);
    $('courseSaveMessage').textContent=added?'Saved to My Classes on this device.':'Already in My Classes on this device.';
    return;
  }
  const related=e.target.closest('[data-related]')?.dataset.related;
  if(related){const parsed=parseSchedule(related,detailedCourse?.campus||'UBCV');if(parsed.length)window.location.assign(courseUrl(parsed[0]));}
});
if (page === 'gpa') {
  const gpaBands=$('letterGradeTable');
  gpaBands.innerHTML=GRADE_BANDS.slice().reverse().map(b=>`<tr><td>${escapeHTML(b.label)}</td><td>${escapeHTML(b.range)}</td></tr>`).join('');
  $('gpaLookup').innerHTML=[...Array(41)].map((_,i)=>{
    const percent=90-i, equiv=gpaEquivalency(percent);
    return `<tr><td>${percent===90?'90–100':percent}%</td><td>${equiv.gpa.toFixed(2)}</td><td>${escapeHTML(equiv.letter)}</td></tr>`;
  }).join('')+ '<tr><td>0–49%</td><td>Not specified in UBC table</td><td>F</td></tr>';
}

if (page === 'explore') {
  const fields={campus:'browseCampus',subjectPrefix:'browseSubject',level:'browseLevel',q:'browseSearch',sort:'browseSort',min85:'browseMin85',maxRange:'browseMaxRange'};
  try{const saved=new URLSearchParams(sessionStorage.getItem('coursewise:browse-state')||'');for(const [k,id] of Object.entries(fields)){if(saved.has(k))$(id).value=saved.get(k)}$('browseRecentComplete').checked=saved.get('recentComplete')==='1';catalogPage=Math.max(1,Number(saved.get('page'))||1)}catch{}
  const queryParams=new URLSearchParams(location.search);const incomingCampus=queryParams.get('campus');if(['UBCV','UBCO'].includes(incomingCampus))$('browseCampus').value=incomingCampus;
  const prefilled = queryParams.get('q');
  if(prefilled){$('browseSearch').value=prefilled.slice(0,80);catalogPage=1}
  browseCatalog();
}
if (page === 'course') {
  const query = new URLSearchParams(location.search);
  const campus = query.get('campus') || 'UBCV';
  const subject = (query.get('subject') || '').toUpperCase();
  const course = (query.get('course') || '').toUpperCase();
  if (validApiPath(campus, subject, course)) {
    detailedCourse = {campus, subject, course, sections:[]};
    renderDedicated(); fetchDedicated(detailedCourse);
  } else {
    $('courseViewStatus').textContent = 'Invalid or missing course code. Search a course to view its report.';
  }
}
const readLocal=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}};
const writeLocal=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{}};
const recentKey='coursewise:recent-public-courses',campusKey='coursewise:preferred-campus';
const storedCampus=readLocal(campusKey,'UBCV');if(['UBCV','UBCO'].includes(storedCampus))$('homeCampus').value=storedCampus;
$('homeCampus').addEventListener('change',()=>writeLocal(campusKey,$('homeCampus').value));
const recents=()=>{const v=readLocal(recentKey,[]);return Array.isArray(v)?v.filter(c=>c&&validApiPath(c.campus,c.subject,c.course)).slice(0,4):[]};
function instructorUrl(c,name) {
 return courseUrl(c)+'&view=instructors&instructor='+encodeURIComponent(name)+'#instructor-report';
}
const bookmarkKey='coursewise:bookmarks';
function bookmarks(){
 const rows=readLocal(bookmarkKey,[]);
 return Array.isArray(rows)?rows.filter(c=>c&&validApiPath(c.campus,c.subject,c.course)):[];
}
function bookmarkButton(c){
 const saved=bookmarks().some(item=>courseKey(item)===courseKey(c));
 return `<button type="button" class="save-mark" aria-label="Bookmark course" aria-pressed="${saved}" title="${saved?'Remove bookmark':'Bookmark course'}"><svg width="20" height="20" viewBox="0 0 20 20" fill="${saved?'currentColor':'none'}" aria-hidden="true"><path d="M4 18V3Q4 2 5 2H15Q16 2 16 3V18L10 14Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></button>`;
}
function renderRecents(){
 const saved=bookmarks();
 $('bookmarks').hidden=!saved.length;
 if(saved.length)$('bookmarks').querySelector('div').innerHTML=saved.map(c=>`<a href="${escapeHTML(courseUrl(c))}">${escapeHTML(courseLabel(c))} · ${c.campus}</a>`).join('');
 const rows=recents();
 const popular=document.querySelector('.popular-searches');
 if(popular)popular.hidden=!!rows.length;
 $('recentCourses').hidden=!rows.length;$('recentCourseLinks').innerHTML=rows.map(c=>`<a class="course-suggestion" href="${escapeHTML(courseUrl(c))}"><strong>${escapeHTML(courseLabel(c))}</strong>${c.campus==='UBCO'?'<small>UBCO</small>':''}</a>`).join('')}
if(page==='course'&&detailedCourse){const c=detailedCourse;writeLocal(recentKey,[{campus:c.campus,subject:c.subject,course:c.course},...recents().filter(x=>courseKey(x)!==courseKey(c))].slice(0,6))}
renderRecents();$('clearRecent').addEventListener('click',()=>{writeLocal(recentKey,[]);renderRecents()});
// Close disclosure menus when leaving them, including keyboard dismissal.
const menus=[...document.querySelectorAll('.nav-more,.lineup-more')];
const filterMenu=document.querySelector('.filter-menu');
// Native select popups may temporarily transfer focus outside the page. Never
// close a form disclosure on blur; only explicit dismissals or outside presses.
if(filterMenu){
 const trigger=filterMenu.querySelector('summary');
 const close=()=>{filterMenu.open=false;trigger.focus({preventScroll:true})};
 filterMenu.addEventListener('click',e=>{if(e.target.closest('[data-filter-done]'))close();if(e.target.closest('[data-filter-clear]'))$('resetBrowse').click()});
 document.addEventListener('pointerdown',e=>{if(filterMenu.open&&!e.composedPath().includes(filterMenu)&&!e.target.closest('#resetBrowse'))filterMenu.open=false});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&filterMenu.open&&!['SELECT','OPTION'].includes(document.activeElement?.tagName)){e.preventDefault();close()}});
}
document.addEventListener('pointerdown',e=>{for(const m of document.querySelectorAll('.course-row-menu[open]'))if(!m.contains(e.target))m.open=false});
document.addEventListener('keydown',e=>{if(e.key==='Escape')for(const m of document.querySelectorAll('.course-row-menu[open]')){m.open=false;m.querySelector('summary')?.focus()}});
document.addEventListener('pointerdown',e=>{for(const menu of menus)if(menu.open&&!menu.contains(e.target))menu.open=false});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){for(const menu of menus)if(menu.open){menu.open=false;menu.querySelector('summary')?.focus()}}});
for(const menu of menus){menu.addEventListener('click',e=>{if(e.target.closest('a,button'))menu.open=false})}

function setupCourseAutocomplete(formId,inputId,campusId,messageId){
 const form=$(formId),input=$(inputId),campus=$(campusId),panel=$(messageId);
 let epoch=0,timer,controller,rows=[],index=-1,lookup=null;
 function close(){epoch++;clearTimeout(timer);controller?.abort();lookup=null;rows=[];index=-1;panel.innerHTML='';panel.classList.remove('error','search-popup');input.setAttribute('aria-expanded','false')}
 function links(){return [...panel.querySelectorAll('.course-suggestion')]}
 function focusResult(i){const a=links();if(!a.length)return;index=(i+a.length)%a.length;a[index].focus()}
 function render(list,heading,footer=''){
   rows=list;index=-1;panel.classList.add('search-popup');panel.classList.remove('error');
   panel.innerHTML=`<div class="search-result-label">${heading}</div><div class="course-suggestions">${list.map(c=>`<a class="course-suggestion" href="${escapeHTML(c.instructor?instructorUrl(c,c.instructor):courseUrl(c))}"><span class="suggestion-code">${escapeHTML(courseLabel(c))}</span><span class="suggestion-title">${escapeHTML(c.instructor||c.title||'Course title unavailable')}${c.campus!==campus.value?` <small>· ${c.campus==='UBCO'?'Okanagan':'Vancouver'}</small>`:''}</span><span class="suggestion-arrow" aria-hidden="true">↗</span></a>`).join('')}${footer}</div>`;
   input.setAttribute('aria-expanded','true');
 }
 async function query(submit=false){
   clearTimeout(timer);
   const request=++epoch;
   const raw=input.value.trim(),camp=campus.value;
   if(raw.length<2){close();return}
   try{
    // Enter can arrive during autocomplete or just after the results appear.
    // Reuse that exact lookup while this popup is open, including in-flight work.
    const url='/api/course-search?'+new URLSearchParams({campus:camp,q:raw,mode:'autocomplete'});
    if(lookup?.url!==url){
      controller?.abort();
      controller=new AbortController();
      lookup={url,promise:fetch(url,{signal:controller.signal}).then(response=>{
        if(!response.ok)throw Error('Search unavailable');
        return response.json();
      })};
    }
    const result=await lookup.promise;
    if(request!==epoch)return;
    const found=result.found&&result.course;const list=[...(found?[result.course]:[]),...(result.people||[]),...(result.suggestions||[])].slice(0,8);
    if(submit&&found){recordUsage('search_success');window.location.assign(courseUrl(result.course));return}
    const more=`<a class="search-all" href="/explore?${new URLSearchParams({q:raw,campus:camp})}">Browse all matching courses →</a>`;
    render(list,result.people?.length?'Instructors and courses':list.length?(result.matchKind==='similar'||(submit&&!found&&!result.matchKind)?'Course not found · Did you mean:':'Matching courses'):'No matching course found',more);
    if(submit&&!found)recordUsage('search_no_match');
   }catch(err){if(request!==epoch||err.name==='AbortError')return;lookup=null;render([],'Search temporarily unavailable','<span class="search-all">Try again or browse courses.</span>')}
 }
 function queue(){close();if(input.value.trim().length>=2){timer=setTimeout(()=>query(),110)}}
 input.addEventListener('input',queue);input.addEventListener('focus',()=>{if(input.value.trim().length>=2&&!rows.length)queue()});
 campus.addEventListener('change',()=>{writeLocal(campusKey,campus.value);queue()});
 form.addEventListener('submit',e=>{e.preventDefault();return query(true)});
 input.addEventListener('keydown',e=>{if(e.key==='ArrowDown'&&links().length){e.preventDefault();focusResult(0)}if(e.key==='Escape'){e.preventDefault();close()}});
 panel.addEventListener('keydown',e=>{const i=links().indexOf(document.activeElement);if(e.key==='Escape'){e.preventDefault();close();input.focus();close()}else if(i>=0&&e.key==='ArrowDown'){e.preventDefault();focusResult(i+1)}else if(i>=0&&e.key==='ArrowUp'){e.preventDefault();if(i===0)input.focus();else focusResult(i-1)}});
 document.addEventListener('pointerdown',e=>{if(!form.contains(e.target)&&!panel.contains(e.target))close()});
 // Native anchors must survive pointer/touch focus changes until click. Outside pointerdown already dismisses.
 form.parentElement.addEventListener('focusout',e=>{const next=e.relatedTarget;if(next&&!form.contains(next)&&!panel.contains(next))close()});
 panel.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse'&&e.target.closest('a'))e.preventDefault()});
 panel.addEventListener('click',e=>{const link=e.target.closest('a.course-suggestion');if(link&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey){e.preventDefault();recordUsage('search_success');window.location.assign(link.href)}});
}
if(page==='course'||page==='home'){
 document.addEventListener('keydown',e=>{
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
     e.preventDefault();
     const input=$(page==='course'?'reportCode':'homeCode');
     input.focus();input.select();
   }
 });
 if(/Mac|iPhone|iPad/.test(globalThis.navigator?.platform))for(const key of document.querySelectorAll('kbd'))key.textContent='⌘ K';
}
setupCourseAutocomplete('homeForm','homeCode','homeCampus','homeMessage');
$('reportCampus').value=detailedCourse?.campus||storedCampus;
setupCourseAutocomplete('reportForm','reportCode','reportCampus','reportMessage');

// Grade Goal Planner: only public course/section distributions are requested
// from the API. User-defined credits and planned grades stay in localStorage.
function plannerEntry(key) {
  const value = plannerSettings.entries[key] || {};
  return {
    credits: validCredits(value.credits) ? value.credits : DEFAULT_CREDITS,
    fixedGrade: validGrade(value.fixedGrade) ? value.fixedGrade : null,
    completed: value.completed === true && validGrade(value.fixedGrade)
  };
}
function updatePlanner(key, patch) {
  plannerSettings.entries[key] = { ...plannerEntry(key), ...patch };
  savePlanner(); render();
}
function planModels() {
  return courses.map(c => {
    const id = courseKey(c), profile = profiles.get(id), options = plannerEntry(id);
    return {
      id, label: courseLabel(c), credits: options.credits, fixedGrade: options.fixedGrade,
      completed: options.completed, average: profile?.average5 ?? profile?.average ?? null,
      distribution: chooseDistribution(profile),
      dataPending: loading.has(id) || (!profile && !errors.has(id)),
      dataError: errors.get(id) || null
    };
  });
}
const fmtPlanner = value => Number.isFinite(value) ? `${value.toFixed(1)}%` : '—';
const fmtStanding = value => Number.isFinite(value) ? `≈${value.toFixed(1)}` : '—';
function renderPlanner() {
  if (page !== 'classes') return;
  const panel = $('gradePlanner');
  panel.hidden = courses.length === 0;
  $('emptyGoals').hidden=courses.length>0;
  $('semesterGlance').hidden=false;
  const target = validGrade(plannerSettings.target) ? plannerSettings.target : 80;
  $('plannerTarget').value = String(target);
  if(!courses.length){$('glanceTarget').innerHTML=gpaNote(target);$('glancePlanned').textContent='—';$('glanceBaseline').textContent='—';$('semesterProgress').textContent='';return;}
  const models = planModels();
  const plan = calculateGradePlan(models, target);
  $('glanceTarget').innerHTML=gpaNote(target);$('glancePlanned').innerHTML=fmtPlanner(plan.achieved)+gpaNote(plan.achieved,true);$('glanceBaseline').innerHTML=fmtPlanner(plan.baseline)+gpaNote(plan.baseline,true);
  $('plannerBaseline').innerHTML=fmtPlanner(plan.baseline)+gpaNote(plan.baseline,true);
  $('plannerBaselineNote').textContent = plan.baselineComplete
    ? 'Recent 5-year course means where available; otherwise all-time means'
    : `Only ${plan.baselineCovered} of ${models.length} courses have published means`;
  $('plannerPercentile').textContent = plan.feasibleCommon ? fmtStanding(plan.percentile) : '—';
  $('plannerAchieved').innerHTML=fmtPlanner(plan.achieved)+gpaNote(plan.achieved,true);
  const delta = plan.achieved == null ? null : plan.achieved - target;
  $('semesterProgress').textContent=delta==null?'Enter planned grades to assess your target.':delta>=-0.05?'Your planned grades meet your semester target.':`Your planned grades are ${Math.abs(delta).toFixed(1)}% below your target.`;
  $('plannerGap').textContent = delta == null ? 'Fix missing-data course grades to complete your scenario'
    : Math.abs(delta) < 0.05 ? 'Meets the target (approximate)' : `${Math.abs(delta).toFixed(1)} percentage points ${delta > 0 ? 'above' : 'below'} target`;
  const messages = [];
  if (models.some(x => x.dataPending)) messages.push('Loading historical records…');
  if (plan.status === 'missing') messages.push(`No defensible common-percentile estimate: ${plan.missing.length} unplanned course(s) lack a complete published grade distribution. Set an assumed grade for those courses to see a partial historical benchmark for the rest.`);
  if (plan.status === 'impossible') messages.push('With your fixed grades, the target is mathematically impossible: unlocked courses would need a weighted average outside 0–100%.');
  if (plan.status === 'outside-common') messages.push('A common estimated quantile cannot reach this target within the historical grade ranges. You can still explore different grades by fixing individual courses.');
  if (plan.status === 'all-fixed') messages.push('All grades are fixed. A common-percentile estimate is not needed.');
  if (plan.feasibleCommon) messages.push(`Common estimated grade quantile in each unlocked course; ties may produce different strict-below ranks. Not a semester ranking or probability.`);
  if (models.some(x => x.distribution?.yearLag >= 5)) messages.push('Some available grade distributions are five or more academic years old.');
  if (!plan.baselineComplete) messages.push('Historical baseline unavailable for at least one course.');
  $('plannerAlert').textContent = messages.join(' ');
  $('plannerAlert').classList.toggle('planner-alert-warning', ['missing','impossible','outside-common'].includes(plan.status));
  const range = $('plannerRange');
  range.hidden = !plan.range;
  if (plan.range) {
    range.innerHTML = `<span>Estimated overall at the same standing across unlocked courses:</span><div><span>25th <b>${fmtPlanner(plan.range.q25)}</b></span><span>50th <b>${fmtPlanner(plan.range.median)}</b></span><span>75th <b>${fmtPlanner(plan.range.q75)}</b></span></div>`;
  }
  const requirement = $('plannerRequirement');
  requirement.textContent = plan.requiredFlexibleAverage == null
    ? `All ${plan.credits} credits fixed.`
    : `Required average: ${fmtPlanner(plan.requiredFlexibleAverage)} across ${models.filter(m => m.fixedGrade == null).reduce((s,x)=>s+x.credits,0)} remaining credits.`;
  $('plannerRows').innerHTML = models.map(model => {
    const row = plan.rows.find(r => r.id === model.id);
    const manual = row.fixed;
    const options = plannerEntry(model.id);
    const displayGrade = row.grade;
    const sliderValue = displayGrade ?? model.average ?? 75;
    const status = model.distribution
      ? `${escapeHTML(model.distribution.session)} · ${model.distribution.n.toLocaleString()} published grades${model.distribution.n<10?' · small sample':''}`
      : model.dataPending ? 'Historical data loading…' : model.dataError ? 'Grade data unavailable' : 'No complete published grade bands';
    const standing = row.percentile == null ? 'Standing unavailable' : `${row.percentileEvidence?.exact?'':'≈'}${rankText(row.percentile)}% scored lower`;
    return `<div class="planner-course-row" data-planner-row="${escapeHTML(model.id)}">
    <div class="planner-course-head"><div><a href="${escapeHTML(courseUrl(courses.find(c=>courseKey(c)===model.id)))}" class="planner-course-name">${escapeHTML(model.label)}</a><span class="planner-course-data">${status}</span></div><span class="planner-course-mean">Historical mean: ${fmtPlanner(model.average)}</span></div>
    <div class="planner-course-controls">
    <label class="planner-credits" title="Use the actual credits in Workday. Some UBC courses are worth 1.5 credits.">Credits<input type="number" data-planner-credits="${escapeHTML(model.id)}" aria-label="Credits for ${escapeHTML(model.label)}" min="0.5" max="18" step="0.5" value="${options.credits}"/></label>
    <div class="planner-grade-control"><div class="planner-grade-top"><label for="planner-grade-${escapeHTML(model.id)}">${options.completed ? 'Final grade' : manual ? 'Fixed grade target' : 'Suggested grade'}</label><strong data-planner-display="${escapeHTML(model.id)}">${displayGrade == null ? 'Set a grade' : fmtPlanner(displayGrade)}</strong></div><input id="planner-grade-${escapeHTML(model.id)}" type="range" min="0" max="100" step="0.5" value="${sliderValue}" data-planner-slider="${escapeHTML(model.id)}" aria-label="Planned percentage for ${escapeHTML(model.label)}"/><span class="planner-grade-foot">${standing}${!manual && displayGrade != null ? ' · Auto suggestion' : manual ? ' · Fixed' : ''}</span></div>
    <label class="planner-manual-grade">Grade %<input type="number" data-planner-number="${escapeHTML(model.id)}" aria-label="Enter grade percentage for ${escapeHTML(model.label)}" min="0" max="100" step="0.1" value="${manual ? options.fixedGrade : displayGrade == null ? '' : displayGrade.toFixed(1)}" placeholder="—"/></label>
    <label class="planner-completed"><input type="checkbox" data-planner-complete="${escapeHTML(model.id)}" ${options.completed?'checked':''}/> Completed</label>
    <button class="text-button planner-release" data-planner-auto="${escapeHTML(model.id)}" type="button" ${!manual?'disabled':''}>Auto ↺</button>
    </div></div>`;
  }).join('');
}
$('plannerTarget').addEventListener('change', e => {
  const value = Number(e.target.value);
  if (!validGrade(value)) { e.target.value = String(plannerSettings.target); return; }
  // A second change/blur event can follow a value commit; don't rebuild inputs
  // and steal focus when the user moves straight to a course grade.
  if (value === plannerSettings.target) return;
  plannerSettings.target = value;
  savePlanner(); renderPlanner();
});
$('plannerRows').addEventListener('input', e => {
  const key = e.target.dataset.plannerSlider;
  if (!key) return;
  const output = $('plannerRows').querySelectorAll('[data-planner-display]');
  for (const label of output) if (label.dataset.plannerDisplay === key) label.textContent = `${Number(e.target.value).toFixed(1)}%`;
});
$('plannerRows').addEventListener('change', e => {
  const el = e.target;
  const key = el.dataset.plannerCredits || el.dataset.plannerSlider || el.dataset.plannerNumber || el.dataset.plannerComplete;
  if (!key) return;
  const current = plannerEntry(key);
  if (el.dataset.plannerCredits) {
    const credits = Number(el.value);
    if (validCredits(credits)) updatePlanner(key, {credits});
    else renderPlanner();
  } else if (el.dataset.plannerSlider || el.dataset.plannerNumber) {
    if (!el.value.trim()) { renderPlanner(); return; }
    const value = Number(el.value);
    if (validGrade(value)) updatePlanner(key, {fixedGrade:value});
    else renderPlanner();
  } else if (el.dataset.plannerComplete) {
    if (el.checked) {
      if (current.fixedGrade == null) {
        $('plannerAlert').textContent = 'Enter your actual final grade in the Grade % box before marking a course completed. Automatic suggestions are not actual grades.';
        $('plannerAlert').classList.add('planner-alert-warning');
        el.checked = false;
        return;
      }
      updatePlanner(key, {completed:true});
    } else updatePlanner(key, {completed:false});
  }
});
$('plannerRows').addEventListener('click', e => {
  const key = e.target.closest('[data-planner-auto]')?.dataset.plannerAuto;
  if (key) updatePlanner(key, {fixedGrade:null,completed:false});
});
$('plannerReset').addEventListener('click', () => {
  for (const c of courses) {
    const key = courseKey(c), options=plannerEntry(key);
    if (!options.completed) plannerSettings.entries[key] = {...options,fixedGrade:null};
  }
  savePlanner();render();
});

matchMedia("(max-width: 700px)").addEventListener("change",()=>{if(page==="course"&&detailedCourse)renderDedicated()});
function chartDetail(e){
 const point=e.target.closest?.('.compact-band-group');
 if(!point)return;
 const detail=point.closest('.compact-chart')?.querySelector('.chart-point-detail');
 if(detail)detail.textContent=point.getAttribute('aria-label')||'';
}
$('courseView').addEventListener('focusin',chartDetail);
$('courseView').addEventListener('click',chartDetail);
function renderCompleted(){
  const node=$('completedBody'),counter=$('completedCount');
  if(!node||!counter)return;
  const items=courses.map(c=>{
    const id=courseKey(c),entry=plannerEntry(id);
    return {id,label:courseLabel(c),credits:entry.credits,completed:entry.completed,finalGrade:entry.fixedGrade,
      distribution:chooseDistribution(profiles.get(id))};
  });
  const report=completedCourseStanding(items);
  counter.textContent=`${report.total} completed`;
  if(!report.total){node.innerHTML='<p class="completed-empty">Enter a final grade and mark a course done.</p>';return;}
  const result=report.standing==null?'—':`${report.exact?'':'≈'}${rankText(report.standing)} percentile`;
  const rows=report.rows.map(r=>{
    const percent=r.evidence?.percentBelow;
    return `<div class="completed-row"><div class="completed-row-name"><strong>${escapeHTML(r.label)}</strong><span>${r.grade.toFixed(1)}% · ${r.credits} credits ${gpaNote(r.grade)}</span></div>
      ${r.available?`<div class="completed-bar" role="img" aria-label="${percent.toFixed(1)}th historical percentile"><span style="width:${Math.max(0,Math.min(100,percent))}%"></span></div><strong class="completed-row-standing">${r.evidence.exact&&percent===100?'Above all recorded grades':`${r.evidence.exact?'':'≈'}Top ${rankText(100-percent)}%`}</strong>`:'<span class="completed-unavailable">Historical bins unavailable</span>'}
      ${r.available?`<small class="completed-provenance">${escapeHTML(r.evidence.session)} · n=${fmtCount(r.evidence.sampleSize)} · ${r.evidence.exact?'exact from published data':`possible ${rankText(r.evidence.lowerBound)}–${rankText(r.evidence.upperBound)}% below`}</small>`:''}</div>`;
  }).join('');
  node.innerHTML=`<div class="completed-total"><span>Average historical course standing</span><strong>${result}</strong><small>${report.covered} of ${report.total} completed courses have complete historical distributions${report.status==='partial'?' · unavailable courses excluded':''}${!report.exact&&report.lowerBound!=null?` · possible average ${rankText(report.lowerBound)}–${rankText(report.upperBound)}% below`:''}</small></div><div class="completed-list">${rows}</div>`;
}

function updateQuickGpa(){const el=$('quickGpa'),v=el.value.trim()===''?null:Number(el.value);const res=v!==null&&v>=0&&v<=100?gpaEquivalency(v):null;$('quickGpaResult').textContent=res?res.letter+' · '+(res.gpa==null?'GPA not specified':fmtGpa(v)+' / 4.33 GPA'):'Enter a percentage from 0 to 100'}
if (page === 'gpa') {
  $('quickGpa').addEventListener('input',updateQuickGpa);
  updateQuickGpa();
}
// Initialize after module setup is complete; especially important when a
// student returns to a saved course lineup after viewing a full report.
if (page === 'classes') {
  render();
  refreshAll();
}

// The two decorative silhouettes use the same coordinates as the 887 × 198
// reference. Resample the contours so the bars stay narrow at every width.
if(page==='home' && typeof ResizeObserver!=='undefined'){
  const host=$('ridges');
  const contours=[
    [[0,116],[37,137],[67,153],[98,170],[136,155],[181,169],[228,143],[249,134],[269,139],[318,110],[340,98],[358,91],[407,58],[435,45],[458,53],[511,84],[563,112],[590,103],[615,111],[648,139],[676,158],[713,142],[770,188],[834,151],[854,162],[887,146]],
    [[0,76],[27,89],[39,90],[63,116],[84,112],[101,142],[117,161],[140,198],[149,173],[161,129],[183,110],[208,117],[243,101],[262,84],[274,81],[306,61],[328,70],[366,49],[384,52],[414,42],[439,39],[470,45],[513,65],[565,99],[592,80],[614,89],[640,80],[693,117],[729,93],[762,112],[776,130],[801,144],[837,122],[867,104],[887,89]]
  ];
  function ridge(points,layer,width){
    const count=Math.round(width/(width<600?4.4:6.6));
    const pitch=887/count, bar=pitch*.72;
    const id=layer?'foreground':'background';
    let segment=1;
    const bars=Array.from({length:count},(_,i)=>{
      const x=(i+.5)*pitch;
      while(points[segment][0]<x)segment++;
      const [x1,h1]=points[segment-1], [x2,h2]=points[segment];
      const h=h1+(x-x1)*(h2-h1)/(x2-x1);
      return `<rect x="${(x-bar/2).toFixed(2)}" width="${bar.toFixed(2)}" y="${(198-h).toFixed(2)}" height="${(h+2).toFixed(2)}" rx="${bar/2}" ry="2.5"/>`;
    }).join('');
    return `<svg viewBox="0 0 887 198" preserveAspectRatio="none" class="ridge-${id}">
      <defs><linearGradient id="ridge-${id}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="var(--crest)"/>
        <stop offset=".54" stop-color="var(--slope)"/>
        <stop offset="1" stop-color="var(--base)"/>
      </linearGradient></defs><g fill="url(#ridge-${id})">${bars}</g></svg>`;
  }
  let lastWidth=0;
  new ResizeObserver(([entry])=>{
    const width=Math.round(entry.contentRect.width);
    if(!width||width===lastWidth)return;
    lastWidth=width;
    host.innerHTML=contours.map((points,i)=>ridge(points,i,width)).join('');
  }).observe(host);
}
