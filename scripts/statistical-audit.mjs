/** Exhaustive real archive audit: exact claims, cross-feature consistency,
 * monotonic ranks, sample provenance, and source limitations. */
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {normalizeProfile,GRADE_BANDS} from '../lib/grades.mjs';
import {distributionFromRows,distributionSupport,standingAtGrade,gradeAtPercentile} from '../lib/distribution.mjs';
import {chooseDistribution,percentileForGrade} from '../lib/planner.mjs';
import {coursePassport,distributionForSelection} from '../lib/passport.mjs';
import {courseComparison} from '../lib/comparison.mjs';
import {compareInstructors,instructorSessions} from '../lib/instructors.mjs';
const data=JSON.parse(gunzipSync(readFileSync(new URL('../data/course-index.json.gz',import.meta.url))));
const stats={profiles:0,retainedSections:0,completePositiveSections:0,completeTerms:0,defaultDistributions:0,gradeRankChecks:0,exactRankChecks:0,quantileChecks:0,ignoredExtrema:0,sectionsWithIgnoredExtrema:0,completeRowsCountMismatchBySource:{},sourceCountMismatchExamples:[],smallDefaultSamples:0,defaultChangedFromTenMinimum:0,largerCohortPreferredOverNewerSmall:0,allTimeMeanDifferentFromPooled:0,instructorsWithTermMixChange:0,instructorsCompared:0,maxTermMixChange:0,exampleTermMixCourse:null};
const close=(a,b)=>Math.abs(a-b)<1e-7;
const samples=[0,1,49,50,55,60,64,68,72,76,80,85,90,95,99,100];
function checkRank(dist,g,label){
 const r=standingAtGrade(dist,g);assert.ok(r,label);
 assert.ok(r.lowerBound<=r.percentBelow+1e-8&&r.percentBelow<=r.upperBound+1e-8&&r.lowerBound>=0&&r.upperBound<=100,label);
 assert.equal(r.exact,r.lowerBound===r.upperBound,label);
 stats.gradeRankChecks++;if(r.exact)stats.exactRankChecks++;
 return r;
}
for(const [key,raw] of Object.entries(data)){
 stats.profiles++;
 const p=normalizeProfile(raw);assert.ok(p,key);
 stats.retainedSections+=p.recentSections.length;
 const terms=[...new Set(p.recentSections.map(r=>r.yearsession))].sort().reverse();
 for(const row of p.recentSections){
  const dist=distributionFromRows([row],row.yearsession,row.section);
  if(!dist)continue;
  stats.completePositiveSections++;
  const support=distributionSupport(dist);assert.ok(support,key);
  stats.ignoredExtrema+=support.ignoredExtrema;
  if(support.ignoredExtrema)stats.sectionsWithIgnoredExtrema++;
  if(row.reported!=null&&row.reported!==dist.n){
   stats.completeRowsCountMismatchBySource[row.source]=(stats.completeRowsCountMismatchBySource[row.source]||0)+1;
   if(stats.sourceCountMismatchExamples.length<10)stats.sourceCountMismatchExamples.push({key,term:row.yearsession,section:row.section,reported:row.reported,binned:dist.n,source:row.source});
  }
  assert.equal(checkRank(dist,support.min,key).percentBelow,0,key);
  if(support.max<100)assert.equal(checkRank(dist,support.max+1,key).percentBelow,100,key);
 }
 let oldDefault=null,latestComplete=null;
 for(const term of terms){
  const dist=distributionForSelection(p,term);
  if(!dist)continue;
  stats.completeTerms++;
  if(!latestComplete)latestComplete=term;
  if(!oldDefault&&dist.n>=10)oldDefault=term;
  const support=distributionSupport(dist);
  assert.ok(support&&support.min<=support.max,key+' '+term);
  let prior=0;
  for(const g of samples){
   const r=checkRank(dist,g,key+' '+term);
   assert.ok(r.percentBelow+1e-8>=prior,key+' nonmonotone rank');prior=r.percentBelow;
  }
  assert.equal(standingAtGrade(dist,support.min).percentBelow,0,key);
  if(support.max<100)assert.equal(standingAtGrade(dist,support.max+1).percentBelow,100,key);
 }
 const dist=chooseDistribution(p),rawDefault=chooseDistribution(raw);
 assert.equal(dist?.session,rawDefault?.session,key+' catalog/UI term');
 assert.equal(dist?.n,rawDefault?.n,key+' catalog/UI sample');
 if(dist){
  stats.defaultDistributions++;if(dist.n<10)stats.smallDefaultSamples++;
  if(dist.session!==oldDefault)stats.defaultChangedFromTenMinimum++;
  if(dist.session!==latestComplete)stats.largerCohortPreferredOverNewerSmall++;
  if(oldDefault)assert.equal(dist.session,oldDefault,key+' larger sample preference');
  const support=distributionSupport(dist);let prior=0,qprior=support.min;
  for(let g=0;g<=100;g++){
   const r=checkRank(dist,g,key),q=gradeAtPercentile(dist,g/100);stats.quantileChecks++;
   assert.ok(r.percentBelow+1e-8>=prior,key+' rank');assert.ok(q>=qprior-1e-8&&q<=support.max+1e-8,key+' quantile');prior=r.percentBelow;qprior=q;
  }
  assert.equal(gradeAtPercentile(dist,0),support.min,key);assert.equal(gradeAtPercentile(dist,1),support.max,key);
  for(const g of [50,80,85,90,100]){
   const rank=standingAtGrade(dist,g),passport=coursePassport(p,{target:g}),compare=courseComparison(p,g).standing;
   assert.equal(passport.term,dist.session,key);assert.ok(close(passport.target.below,rank.percentBelow),key+' passport');
   assert.ok(close(compare.percentBelow,rank.percentBelow),key+' comparison');
   assert.ok(close(percentileForGrade(dist,g),rank.percentBelow),key+' planner');
   assert.equal(passport.target.exact,rank.exact,key);
  }
 }
 const published=(p.coverage?.sessionDetails||[]).filter(r=>Number.isFinite(r.average));
 if(published.length>1&&published.every(r=>Number.isFinite(r.reported)&&r.reported>0)&&new Set(published.map(r=>r.source)).size===1){
  const pooled=published.reduce((a,r)=>a+r.average*r.reported,0)/published.reduce((a,r)=>a+r.reported,0);
  if(Math.abs(pooled-p.average)>1)stats.allTimeMeanDifferentFromPooled++;
 }
 const all=instructorSessions(p),groups=compareInstructors(p,'all').instructors;
 for(const group of groups){
  if(group.difference==null)continue;stats.instructorsCompared++;
  const matched=all.filter(r=>group.matchedTerms.includes(r.yearsession)&&Number.isFinite(r.average));
  const weighted=group.referenceMethod==='student-weighted section means';
  const denom=matched.reduce((a,r)=>a+(weighted?r.reported:1),0);
  const oldReference=matched.reduce((a,r)=>a+r.average*(weighted?r.reported:1),0)/denom;
  const change=Math.abs(oldReference-group.referenceAverage);
  if(change>=.05)stats.instructorsWithTermMixChange++;
  if(change>stats.maxTermMixChange){stats.maxTermMixChange=change;stats.exampleTermMixCourse=key;}
 }
}
const cpen=normalizeProfile(data['UBCV:CPEN:211']);
assert.equal(coursePassport(cpen,{term:'2025W',target:100}).target.below,100);
assert.equal(coursePassport(cpen,{term:'2025W',target:100}).target.exact,true);
assert.equal(coursePassport(cpen,{term:'2024W',target:100}).target.exact,false);
stats.cpen211_2025W=coursePassport(cpen,{term:'2025W',target:100}).target;
assert.ok(stats.profiles>20000);
mkdirSync('preview-screenshots',{recursive:true});writeFileSync('preview-screenshots/statistical-audit.json',JSON.stringify(stats,null,2));
console.log('CW_STAT_AUDIT '+JSON.stringify(stats));
