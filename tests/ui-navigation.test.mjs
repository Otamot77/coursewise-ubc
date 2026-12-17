import test from 'node:test';
import assert from 'node:assert/strict';

// Rendering regression tests for the real app module. The original v0.7 bug
// was a ReferenceError *after* valid grade data returned, which API-only tests
// did not detect. These tests use a minimal DOM so CI needs no browser setup.
const COUNTS = { '<50': 0, '50-54': 2, '55-59': 0, '60-63': 0,
  '64-67': 1, '68-71': 1, '72-75': 2, '76-79': 6, '80-84': 23,
  '85-89': 13, '90-100': 1 };
const fixture = {
  stats: { course_title:'Test Course', average:79.2,
    average_past_5_yrs:78.9, max_course_avg:80.7,
    min_course_avg:77.1,max_grade:94,min_grade:10 },
  history: {yearsessions: {'2023W':77.1,'2024W':79.2,'2025W':80.3}},
  recentSections:[{yearsession:'2025W',section:'101',average:80.3,
    reported:49,reportedKind:'Reported',high:92,low:50,median:81,p25:80,p75:85,
    distribution:COUNTS,statusCounts:{},educators:['Prof Example'],source:'PAIR'}],
  coverage:{latestPublished:'2025W',yearsessions:3,sessionDetails:[{yearsession:'2025W',average:80.3,reported:49,sectionsTotal:1}]},
  teachingTeam:[{name:'Prof Example',yearsessions:{'2025W':['101']}}],
  sources:{stats:'local PAIR CSV'},relatedCodes:[]
};

class MockElement {
  constructor(id){
    this.id=id;this.value=id==='sortSelect'?'original':'UBCV';this.checked=false;
    this.hidden=false;this.textContent='';this.innerHTML='';this.dataset={};
    this.parentElement=this;this.listeners=new Map();this.classList={toggle(){},add(){},remove(){}};
  }
  addEventListener(type, handler){const previous=this.listeners.get(type);this.listeners.set(type, previous ? (...args)=>{previous(...args);handler(...args);} : handler);}
  setAttribute(){}
  scrollIntoView(){}
  querySelectorAll(){return [];}
  querySelector(selector){
    if (this.id === 'courseView' && selector === '#instructor-comparison') {
      const host=this;
      // A minimal replacement host to exercise delegated events without JSDOM.
      return {set outerHTML(value){host.innerHTML=value;}};
    }
    return null;
  }
}
let sequence=0;
const storage=new Map();
async function mount(path, search='', missing=false) {
  const nodes=new Map();
  globalThis.document={
    getElementById(id){if(!nodes.has(id))nodes.set(id,new MockElement(id));return nodes.get(id);},
    body:new MockElement('body'),querySelector(selector){if(selector==='.workspace-dashboard')return this.getElementById('workspace-dashboard');return null},querySelectorAll(){return []},addEventListener(){}
  };
  globalThis.location={search,hash:'',href:'http://test.local'+path+search};
  globalThis.window={location:{pathname:path},addEventListener(){},scrollTo(){}};
  globalThis.matchMedia=()=>({matches:false,addEventListener(){}});
  globalThis.localStorage={getItem(key){return storage.get(key)??null;},setItem(key,val){storage.set(key,val);}};
  const calls=[];
  globalThis.fetch=async (url)=>{
    calls.push(url);
    if(String(url).startsWith('/api/course?')) return new Response(JSON.stringify(missing?{error:'Course not found in the local grade archive.'}:fixture),{status:missing?404:200,headers:{'content-type':'application/json'}});
    if(String(url).startsWith('/api/course-search?')) return new Response(JSON.stringify({found:false,course:null,suggestions:[{campus:'UBCV',subject:'MATH',course:'100',title:'Differential Calculus'}]}),{status:200,headers:{'content-type':'application/json'}});
    return new Response(JSON.stringify({error:'Unexpected URL'}),{status:404,headers:{'content-type':'application/json'}});
  };
  await import(`../assets/app.mjs?ui-test=${++sequence}`);
  // Let the asynchronously loaded API profile update the DOM.
  for (let tries=0;tries<40;tries++) {
    await new Promise(resolve=>setTimeout(resolve,2));
    if(path==='/course' && nodes.get('courseView')?.innerHTML.includes('standalone-course'))break;
    if(path==='/my-classes' && nodes.get('courseCards')?.innerHTML.includes('78.9%'))break;
  }
  return {nodes, calls, get:(id)=>nodes.get(id)};
}

test('a bare course link opens Grades and keeps explicit report links available',async()=>{
  const state=await mount('/course','?campus=UBCV&subject=ACAM&course=300');
  const html=state.get('courseView').innerHTML;
  assert.match(html,/data-course-view="grades" aria-current="page"/);
  assert.match(html,/id="course-distribution"/);
  assert.match(html,/view=instructors" data-course-view="instructors"/);
  assert.doesNotMatch(html,/id="instructor-comparison"/);
});

test('full course report renders all loaded grade bands and section options without JavaScript errors',async()=>{
  const state=await mount('/course','?campus=UBCV&subject=ACAM&course=300&view=grades');
  assert.equal(state.get('courseViewStatus').hidden,true);
  const html=state.get('courseView').innerHTML;
  assert.match(html,/Test Course/);
  assert.match(html,/grade-distribution-svg/);
  assert.match(html,/distribution-svg-bar/);
  assert.match(html,/Section 101/);
  assert.match(html,/80\.3%/);
  assert.match(html,/data-rank-mode="Percentile"/);
  assert.match(html,/Target grade/);
  assert.match(html,/80%\+/);
});

test('My Classes restores saved courses and stats after navigating back from full report',async()=>{
  storage.set('coursewise:schedule:v1',JSON.stringify([{campus:'UBCV',subject:'ACAM',course:'300',sections:['101']} ]));
  const state=await mount('/my-classes');
  const html=state.get('courseCards').innerHTML;
  assert.match(html,/lineup-course/);
  assert.match(html,/78\.9%/);
  assert.match(html,/2025W/);
  assert.match(html,/Test Course/);
  assert.match(state.get('dataStatus').textContent,/1 courses with data/);
  assert.equal(state.get('courseCount').textContent,1);
});

test('linked instructor averages lead the course report and distributions follow the selected tab',async()=>{
  const state=await mount('/course','?campus=UBCV&subject=ACAM&course=300&view=instructors');
  const html=state.get('courseView').innerHTML;
  assert.match(html,/id="instructor-title">Instructors/);
  assert.match(html,/<a class="roster-link" href="[^"]+instructor=Prof%20Example#instructor-report"/);
  assert.match(html,/data-instructor-name="Prof Example"/);
  assert.match(html,/data-instructor-pick/);
  assert.doesNotMatch(html,/id="instructor-featured"/);
  assert.match(html,/class="change-neutral"/);
  assert.doesNotMatch(html,/id="course-distribution"/);
  assert.match(html,/data-course-view="instructors" aria-current="page"/);
  assert.match(html,/vs\. course/);
  assert.match(html,/Term-matched reference: 80\.3%/);
  assert.match(html,/Graded \/ attributed sections/);
  assert.equal((html.match(/<table class="roster-table">[\s\S]*?<\/thead>/)?.[0].match(/<th(?:\s|>)/g)||[]).length,6);
  assert.match(html,/0\.0%/);
  const gradeState=await mount('/course','?campus=UBCV&subject=ACAM&course=300&view=grades');
  const gradeHtml=gradeState.get('courseView').innerHTML;
  assert.match(gradeHtml,/section-stats-visible/);
  assert.doesNotMatch(gradeHtml,/Grade spread \(std\. dev\.\)/);
  assert.match(gradeHtml,/Median grade/);
  assert.match(gradeHtml,/25th percentile/);
  assert.match(gradeHtml,/Grades ≥ 50%/);
  assert.doesNotMatch(gradeHtml,/<summary>More section statistics/);
  assert.doesNotMatch(gradeHtml,/id="instructor-comparison"/);
  const historyState=await mount('/course','?campus=UBCV&subject=ACAM&course=300&view=history');
  const historyHtml=historyState.get('courseView').innerHTML;
  assert.match(historyHtml,/history-hover-tooltip/);
  assert.match(historyHtml,/Highest and lowest course-term averages/);
  assert.doesNotMatch(historyHtml,/id="course-distribution"|id="instructor-comparison"/);
  // The historical summary must not repeat individual highest/lowest marks.
  const historical=historyHtml.match(/<section class="historical-stat-summary"[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(historical);
  assert.doesNotMatch(historical,/Highest individual mark|Lowest individual mark/);
});

test('deep-linked instructor full report shows section results and distribution',async()=>{
  const state=await mount('/course','?campus=UBCV&subject=ACAM&course=300&instructor=Prof%20Example');
  const html=state.get('courseView').innerHTML;
  assert.match(html,/id="instructor-report"/);
  assert.match(html,/data-compare-with/);
  assert.match(html,/Prof Example/);
  assert.match(html,/Section-by-section results/);
  assert.match(html,/data-instructor-report-term/);
  assert.doesNotMatch(html,/Grade spread \(SD\)/);
  assert.match(html,/Find on Rate My Professors/);
  assert.match(html,/grade-distribution-svg/);
  assert.match(html,/80\.3%/);
  assert.match(html,/2025W/);
});


test('clicking a name opens section data and closing restores the roster',async()=>{
  const state=await mount('/course','?campus=UBCV&subject=ACAM&course=300&view=instructors');
  const onClick=state.get('courseView').listeners.get('click');
  const targetFor=(selector,value)=>({closest:asked=>asked===selector?value:null});
  onClick({target:targetFor('[data-instructor-report]',{dataset:{instructorReport:'UBCV:ACAM:300',instructorName:'Prof Example'}})});
  const report=state.get('courseView').innerHTML;
  assert.match(report,/id="instructor-report"/);
  assert.match(report,/data-individual/);
  assert.match(report,/grade-distribution-svg/);
  assert.match(report,/80\.3%/);
  assert.match(report,/Section-by-section results/);
  onClick({target:targetFor('[data-instructor-close]',{dataset:{instructorClose:'UBCV:ACAM:300'}})});
  const restored=state.get('courseView').innerHTML;
  assert.match(restored,/id="instructor-title">Instructors/);
  assert.doesNotMatch(restored,/id="instructor-report"/);
});

test('roster defers the comparison plot until two instructors are selected',async()=>{
 const state=await mount('/course','?campus=UBCV&subject=ACAM&course=300&view=instructors');
 const html=state.get('courseView').innerHTML;
 assert.doesNotMatch(html,/class="instructor-dist-svg"/);
 assert.match(html,/data-instructor-pick/);
 assert.doesNotMatch(html,/class="grouped-instructor-svg"/);
 assert.doesNotMatch(html,/id="selected-instructor-comparison"/);
 const src=(await import('node:fs')).readFileSync(new URL('../assets/app.mjs',import.meta.url),'utf8');
 assert.match(src,/state\.picks\.length < 2/);
 assert.match(src,/state\.showCompare=state\.picks\.length===2/);
 assert.match(src,/state\.showCompare=state\.picks\.length===2/);
});
test('redesign navigation, density stylesheet and completed-course panel are present',async()=>{
  const {readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const css=readFileSync(new URL('../assets/redesign.css',import.meta.url),'utf8');
  assert.match(html,/Find your next course/);
  assert.doesNotMatch(html,/class="home-tools"/);
  assert.match(html,/data-nav="classes"/);
  assert.match(html,/class="nav-more"/);
  assert.match(html,/id="completedStanding"/);
  assert.match(html,/id="completedBody"/);
  assert.match(html,/id="importToggle"/);
  assert.match(html,/id="plannerRows"/);
  assert.match(css,/\.site-header\{height:62px;position:sticky/);
  assert.match(css,/\.workspace-dashboard\{display:grid/);
  assert.match(css,/\.instructor-feature\{/);
  assert.match(css,/\.completed-standing\{/);
});

test('comparison table shows median/quartiles/high-low and recalculates the percentile threshold',async()=>{
  storage.set('coursewise:schedule:v1',JSON.stringify([{campus:'UBCV',subject:'ACAM',course:'300',sections:['101']}]));
  const state=await mount('/my-classes');
  const pick=state.get('courseCards').listeners.get('change');
  pick({target:{dataset:{select:'UBCV:ACAM:300'},checked:true}});
  state.get('showCompare').listeners.get('click')();
  const html=state.get('comparisonTable').innerHTML;
  assert.match(html,/Median grade/);
  assert.match(html,/25th-percentile grade/);
  assert.match(html,/75th-percentile grade/);
  assert.match(html,/Highest \/ lowest individual mark/);
  assert.match(html,/Students in most recent term/);
  assert.match(html,/80\.3%/);
  assert.match(html,/81\.0%/);
  assert.match(html,/Standing at 80%/);
  assert.doesNotMatch(html,/Teaching team entries|History range|Source unavailable/);
  state.get('compareTargetGrade').value='82';
  state.get('compareTargetGrade').listeners.get('input')();
  assert.match(state.get('comparisonTable').innerHTML,/Standing at 82%/);
});


test('homepage keeps unrecognized course codes inline and only navigates on exact catalog match',async()=>{
  storage.clear();
  const state=await mount('/');
  const navigated=[];
  globalThis.window.location.assign=url=>navigated.push(url);
  let valid=false;
  globalThis.fetch=async url=>{
    const target=new URL(url,'http://test.local');
    const q=target.searchParams.get('q');
    valid=q==='CPSC 110';
    return new Response(JSON.stringify(valid?
      {found:true,course:{campus:'UBCV',subject:'CPSC',course:'110',title:'Computing'},suggestions:[]}:
      {found:false,course:null,suggestions:[{campus:'UBCV',subject:'MATH',course:'100',title:'Differential Calculus'}]}),
      {status:200,headers:{'content-type':'application/json'}});
  };
  state.get('homeCode').value='FFFF222';
  await state.get('homeForm').listeners.get('submit')({preventDefault(){}});
  assert.equal(navigated.length,0,'Invalid course should never navigate');
  assert.match(state.get('homeMessage').innerHTML,/Course not found/);
  assert.match(state.get('homeMessage').innerHTML,/Did you mean/);
  assert.match(state.get('homeMessage').innerHTML,/MATH 100/);
  state.get('homeCode').value='CPSC 110';
  await state.get('homeForm').listeners.get('submit')({preventDefault(){}});
  assert.deepEqual(navigated,['/course?campus=UBCV&subject=CPSC&course=110']);
});

test('invalid direct course URLs display a not-found state, not a fabricated course report',async()=>{
  const state=await mount('/course','?campus=UBCV&subject=FFFF&course=222',true);
  for(let i=0;i<30&&!state.get('courseView').innerHTML.includes('Course not found');i++)await new Promise(r=>setTimeout(r,2));
  const html=state.get('courseView').innerHTML;
  assert.match(html,/Course not found/);
  assert.match(html,/Search another course/);
  assert.doesNotMatch(html,/data-rank-mode="Percentile"/);
  assert.doesNotMatch(html,/grade-distribution-svg/);
});

test('course details distinguish an absent listing from an entry with no listed prerequisites', async()=>{
  const open = async () => {
    const state = await mount('/course','?campus=UBCO&subject=TEST&course=100');
    state.get('calendarDialog').showModal = () => {};
    state.get('courseInfo').listeners.get('click')();
    return state;
  };
  const missing = await open();
  assert.match(missing.get('calendarContent').innerHTML, /no matching Calendar entry/);
  assert.doesNotMatch(missing.get('calendarContent').innerHTML, /None listed/);
  try {
    fixture.calendar = {title:'A & B', description:'<test>', credits:'3-6', unit:'Faculty of Arts'};
    const state = await open();
    assert.equal(state.get('courseCredits').textContent, '3-6 credits');
    const details = state.get('calendarContent').innerHTML;
    assert.match(details, /None listed in the course entry/);
    assert.match(details, /okanagan\.calendar\.ubc\.ca\/course-descriptions\/subject\/testo/);
    assert.match(details, /&lt;test&gt;/);
    assert.match(details, /Faculty of Arts/);
  } finally {
    delete fixture.calendar;
  }
});
