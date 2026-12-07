/** Shared rank model for published integer-grade bands.
 * The archive reports whole-number extrema. Bounds are logical consequences
 * of published counts and compatible extrema, NOT estimated individual marks.
 * Uniform remaining mass is an explicitly approximate point estimate.
 */
import { GRADE_BANDS } from './grades.mjs';
export const GRADE_EDGES=[0,50,55,60,64,68,72,76,80,85,90,100];
const count=x=>Number.isSafeInteger(x)&&x>=0;
const mark=x=>Number.isInteger(x)&&x>=0&&x<=100;
const validBins=b=>Array.isArray(b)&&b.length===11&&b.every(count);
const sum=b=>b.reduce((a,c)=>a+c,0);
const first=b=>b.findIndex(v=>v>0);
const last=b=>b.findLastIndex(v=>v>0);
const end=i=>i===10?100:GRADE_EDGES[i+1]-1;
const binOf=g=>GRADE_EDGES.findIndex((x,i)=>i<11&&g>=x&&g<=end(i));
const cache=new WeakMap();
export function distributionFromRows(rows,session,section='ALL'){
 if(!Array.isArray(rows)||!rows.length)return null;
 const components=[];
 for(const row of rows){
  const bins=GRADE_BANDS.map(b=>row.distribution?.[b.key]);
  if(!validBins(bins))return null;
  const n=sum(bins);
  if(n)components.push({bins,n,low:row.low??null,high:row.high??null});
 }
 if(!components.length)return null;
 const bins=Array.from({length:11},(_,i)=>components.reduce((n,c)=>n+c.bins[i],0));
 const n=sum(bins);
 return {session,section,bins,n,sections:rows.length,components,approximate:true};
}
function prepare(dist){
 if(!dist||typeof dist!=='object')return null;
 if(cache.has(dist))return cache.get(dist);
 if(!validBins(dist.bins)||!Number.isSafeInteger(dist.n)||dist.n<1||sum(dist.bins)!==dist.n)return null;
 const components=dist.components??[{bins:dist.bins,n:dist.n,low:dist.low,high:dist.high}];
 if(!Array.isArray(components)||!components.length||components.some(c=>!c||!validBins(c.bins)||!Number.isSafeInteger(c.n)||c.n<1||sum(c.bins)!==c.n)
 ||components.reduce((n,c)=>n+c.n,0)!==dist.n||dist.bins.some((n,i)=>components.reduce((total,c)=>total+c.bins[i],0)!==n))return null;
 const masses=new Float64Array(101),fixedMasses=new Float64Array(101),lower=new Float64Array(102),upper=new Float64Array(102);
 let ignoredExtrema=0,usedExtrema=0;
 for(const c of components){
  const loBin=first(c.bins),hiBin=last(c.bins);
  let lo=mark(c.low)&&binOf(c.low)===loBin?c.low:null;
  let hi=mark(c.high)&&binOf(c.high)===hiBin?c.high:null;
  // Contradictory extrema cannot constrain a published histogram. Do not
  // discard the counts or silently repair the underlying source record.
  if(lo!==null&&hi!==null&&(lo>hi||(loBin===hiBin&&lo!==hi&&c.n===1))){lo=null;hi=null}
  ignoredExtrema+=Number(c.low!=null&&lo===null)+Number(c.high!=null&&hi===null);
  usedExtrema+=Number(lo!==null)+Number(hi!==null);
  for(let i=0;i<11;i++){
   const n=c.bins[i];if(!n)continue;
   const a=i===loBin&&lo!==null?lo:GRADE_EDGES[i];
   const b=i===hiBin&&hi!==null?hi:end(i);
   // At least one outcome attained each reported extremum. If the support
   // collapses to a single mark, every outcome in this band is determined.
   const forced=a===b?[[a,n]]:[...(i===loBin&&lo!==null?[[a,1]]:[]),...(i===hiBin&&hi!==null?[[b,1]]:[])];
   const rest=n-forced.reduce((total,[,v])=>total+v,0);
   // Difference arrays: a fixed outcome becomes strictly below at g+1;
   // an unknown outcome is certainly below after b and possibly below after a.
   for(const [g,v] of forced){
    masses[g]+=v;fixedMasses[g]+=v;lower[g+1]+=v;upper[g+1]+=v;
   }
   if(rest)for(let g=a;g<=b;g++)masses[g]+=rest/(b-a+1);
   lower[b+1]+=rest;upper[a+1]+=rest;
  }
 }
 const prefix=new Float64Array(102);
 for(let g=0;g<=100;g++){
  prefix[g+1]=prefix[g]+masses[g];lower[g+1]+=lower[g];upper[g+1]+=upper[g];
 }
 prefix[101]=dist.n;
 // A single known outcome can exhaust its bin even with the other
 // extremum missing. Use actual positive mass support, not empty slots.
 const min=masses.findIndex(v=>v>0),max=masses.findLastIndex(v=>v>0);
 const result={min,max,masses,fixedMasses,prefix,lower,upper,usedExtrema,ignoredExtrema};
 cache.set(dist,result);return result;
}
/** Strictly below the requested mark; ties count at-or-above. For a
 * fractional cutoff, the number of whole marks strictly below is the
 * same as at the ceiling integer. */
export function standingAtGrade(dist,grade){
 if(typeof grade!=='number'||!Number.isFinite(grade)||grade<0||grade>100)return null;
 const m=prepare(dist);if(!m)return null;
 const k=Math.ceil(grade),lo=m.lower[k],hi=m.upper[k],exact=lo===hi;
 const percent=x=>Math.max(0,Math.min(100,100*x/dist.n));
 const estimate=exact?lo:Math.max(lo,Math.min(hi,m.prefix[k]));
 return {percentBelow:percent(estimate),lowerBound:percent(lo),upperBound:percent(hi),exact,session:dist.session,sampleSize:dist.n,
  reason:exact?(grade>m.max?'above historical support':grade<=m.min?'at or below historical support':'published counts and grade limits'):'within-band estimate',
  usedExtrema:m.usedExtrema,ignoredExtrema:m.ignoredExtrema};
}
/** Continuous illustrative quantile for grade planning. Interpolation is
 * bounded by the lowest/highest possible whole mark; it is not an inverse
 * of strict empirical rank when ties or fractional grades occur. */
export function gradeAtPercentile(dist,p){
 if(!Number.isFinite(p))return null;
 const m=prepare(dist);if(!m)return null;
 if(p<=0)return m.min;if(p>=1)return m.max;
 const target=p*dist.n;
 for(let g=m.min;g<=m.max;g++){
  const mass=m.masses[g];
  if(mass>0&&m.prefix[g+1]>=target-1e-10){
   const fixed=m.fixedMasses[g],remaining=mass-fixed;
   // Keep known tied outcomes at their mark; interpolate only uncertain
   // mass for the illustrative fractional planning grade.
   if(remaining<=1e-10||target<=m.prefix[g]+fixed)return g;
   return Math.min(m.max,g+Math.max(0,Math.min(1,(target-m.prefix[g]-fixed)/remaining)));
  }
 }
 return m.max;
}
export function distributionSupport(dist){
 const m=prepare(dist);return m?{min:m.min,max:m.max,usedExtrema:m.usedExtrema,ignoredExtrema:m.ignoredExtrema}:null;
}
