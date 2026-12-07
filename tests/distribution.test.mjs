import test from 'node:test';
import assert from 'node:assert/strict';
import {GRADE_BANDS} from '../lib/grades.mjs';
import {distributionFromRows,standingAtGrade,distributionSupport,gradeAtPercentile} from '../lib/distribution.mjs';
import {chooseDistribution,percentileForGrade,calculateGradePlan} from '../lib/planner.mjs';
import {coursePassport} from '../lib/passport.mjs';
import {courseComparison} from '../lib/comparison.mjs';
import {completedCourseStanding} from '../lib/completed.mjs';
const row=(bins,low=null,high=null,section='101',yearsession='2025W')=>({yearsession,section,low,high,distribution:Object.fromEntries(GRADE_BANDS.map((b,i)=>[b.key,bins[i]]))});
const last=(n)=>[0,0,0,0,0,0,0,0,0,0,n];
const cpen=[16,8,17,19,30,46,49,30,52,24,29];
const profile={recentSections:[row(cpen,4,99),row(last(20),90,100,'101','2024W')]};
test('real CPEN 211 2025W 100% ranks above every recorded outcome across all features',()=>{
 const dist=chooseDistribution(profile);assert.equal(dist.n,320);
 const stand=standingAtGrade(dist,100);assert.equal(stand.percentBelow,100);assert.equal(stand.exact,true);
 assert.equal(stand.lowerBound,100);assert.equal(stand.upperBound,100);
 assert.equal(percentileForGrade(dist,100),100);
 assert.equal(coursePassport(profile,{target:100}).target.atOrAbove,0);
 assert.equal(courseComparison(profile,100).standing.percentBelow,100);
 assert.equal(completedCourseStanding([{id:'cpen',completed:true,finalGrade:100,credits:4,distribution:dist}]).standing,100);
 assert.equal(gradeAtPercentile(dist,1),99);assert.equal(gradeAtPercentile(dist,0),4);
 assert.equal(standingAtGrade(dist,4).percentBelow,0);
 assert.ok(standingAtGrade(dist,99).percentBelow<100);
 assert.ok(standingAtGrade(dist,99).upperBound<=319/320*100);
 assert.equal(coursePassport(profile,{term:'2024W',target:100}).target.exact,false);
});
test('known ties and single-mark bands, empty upper bands, fractional cutoffs',()=>{
 const d=distributionFromRows([row(last(20),99,99)],'2025W');
 assert.equal(standingAtGrade(d,99).percentBelow,0);assert.equal(standingAtGrade(d,99.1).percentBelow,100);
 assert.equal(standingAtGrade(d,100).exact,true);
 assert.equal(gradeAtPercentile(d,.5),99);
 const x=distributionFromRows([row([0,0,0,0,0,0,0,0,0,5,0],85,89)],'2025W');
 assert.equal(standingAtGrade(x,95).exact,true);
 assert.equal(standingAtGrade(x,95).percentBelow,100);
});
test('each section contributes its own limits, unknown extrema do not prove rank',()=>{
 const a=row(last(20),91,99),b=row(last(10),95,100,'102'),c=row(last(5),null,null,'103');
 const d=distributionFromRows([a,b,c],'2025W');
 const r=standingAtGrade(d,100);
 assert.equal(r.exact,false);assert.ok(r.lowerBound>=20/35*100);
 assert.ok(r.upperBound<=34/35*100+1e-9);
 assert.ok(r.percentBelow>=r.lowerBound&&r.percentBelow<=r.upperBound);
 const known=distributionFromRows([a,b],'2025W');
 assert.ok(standingAtGrade(known,100).upperBound<100);
});
test('contradictory high/low never override valid histogram counts',()=>{
 const d=distributionFromRows([row(last(20),20,85)],'2025W');
 assert.equal(distributionSupport(d).ignoredExtrema,2);
 assert.equal(standingAtGrade(d,85).percentBelow,0);
 assert.equal(standingAtGrade(d,100).exact,false);
 const single=distributionFromRows([row(last(1),91,99)],'2025W');
 assert.equal(distributionSupport(single).ignoredExtrema,2);
});
test('ranks and estimated quantiles are monotone and bounded; exact implies equal bounds',()=>{
 const d=chooseDistribution(profile),support=distributionSupport(d);
 let prev=0,qprev=support.min;
 for(let i=0;i<=1000;i++){
  const r=standingAtGrade(d,i/10),q=gradeAtPercentile(d,i/1000);
  assert.ok(r.percentBelow+1e-9>=prev);assert.ok(r.lowerBound<=r.percentBelow+1e-9&&r.percentBelow<=r.upperBound+1e-9);
  assert.equal(r.exact,r.lowerBound===r.upperBound);assert.ok(q>=qprev-1e-9&&q<=support.max);prev=r.percentBelow;qprev=q;
 }
});
test('common-quantile solver never claims target achieved across a grade gap',()=>{
 const d=distributionFromRows([row([0,0,0,0,0,0,0,10,0,0,10],76,99)],'2025W');
 const r=calculateGradePlan([{id:'gap',credits:3,average:85,distribution:d}],85);
 assert.equal(r.status,'outside-common');assert.equal(r.achieved,null);assert.equal(r.feasibleCommon,false);
 const high=calculateGradePlan([{id:'cpen',credits:4,average:72,distribution:chooseDistribution(profile)}],100);
 assert.equal(high.status,'outside-common');assert.equal(high.range.max,99);
});
test('prefer a complete larger cohort, retain explicit small samples and fallback when necessary',()=>{
 const p={recentSections:[row(last(4),96,99),row(last(10),91,100,'101','2024W')]};
 assert.equal(chooseDistribution(p).session,'2024W');
 assert.equal(coursePassport(p).term,'2024W');
 assert.equal(coursePassport(p,{term:'2025W'}).sampleSize,4);
 const tiny={recentSections:[row(last(4),96,99)]};
 assert.equal(chooseDistribution(tiny).session,'2025W');assert.equal(coursePassport(tiny).sampleSize,4);
 const bad=row(last(4),96,99);bad.distribution['<50']=null;
 assert.equal(chooseDistribution({recentSections:[bad]}),null);
});
test('truncated single retained section cannot masquerade as entire term quartiles',()=>{
 const r={...row(last(20),95,99),median:96,p25:95,p75:98};
 const p={recentSections:[r],coverage:{sessionDetails:[{yearsession:'2025W',sectionsTotal:2}]}};
 assert.equal(courseComparison(p).quartiles.method,'unavailable');
 assert.equal(coursePassport(p,{term:'2025W'}).median,null);
 assert.equal(coursePassport(p,{term:'2025W',section:'101'}).median,96);
});

test('single known outcome exhausts its bin even when one extremum is missing',()=>{
 const d=distributionFromRows([row(last(1),95,null)],'2025W');
 assert.deepEqual(distributionSupport(d),{min:95,max:95,usedExtrema:1,ignoredExtrema:0});
 assert.equal(gradeAtPercentile(d,0),95);assert.equal(gradeAtPercentile(d,1),95);
 assert.equal(standingAtGrade(d,96).percentBelow,100);
});
test('deterministic generated student records always fall inside mathematical rank bounds',()=>{
 let seed=123456789;const next=()=>((seed=Math.imul(1664525,seed)+1013904223|0)>>>0)/2**32;
 const edges=[0,50,55,60,64,68,72,76,80,85,90];
 for(let t=0;t<200;t++){
  const all=[],sections=[];
  for(let j=0;j<1+Math.floor(next()*4);j++){
   const marks=Array.from({length:1+Math.floor(next()*70)},()=>Math.floor(next()*101));
   const counts=Array(11).fill(0);for(const g of marks)counts[edges.findLastIndex(e=>e<=g)]++;
   sections.push(row(counts,next()<.8?Math.min(...marks):null,next()<.8?Math.max(...marks):null,String(101+j)));
   all.push(...marks);
  }
  const d=distributionFromRows(sections,'2025W');
  for(let g=0;g<=100;g++){
   const truth=100*all.filter(x=>x<g).length/all.length,r=standingAtGrade(d,g);
   assert.ok(r.lowerBound<=truth+1e-9&&truth<=r.upperBound+1e-9,'truth outside rank bounds');
   if(r.exact)assert.ok(Math.abs(r.percentBelow-truth)<1e-9);
  }
 }
});
