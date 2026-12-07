/** Credit-weighted grade planning from published, *complete* grade-band counts.
 * A common per-course percentile is NOT an observed percentile of whole-term
 * averages, because the archive has no cross-course student-level records.
 */
import { distributionFromRows, gradeAtPercentile, standingAtGrade } from './distribution.mjs';
export { GRADE_EDGES, gradeAtPercentile } from './distribution.mjs';
export const DEFAULT_CREDITS = 3;
const n = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
export const validCredits = value => n(value) != null && value >= 0.5 && value <= 18 && Math.round(value * 2) === value * 2;
export const validGrade = value => n(value) != null && value >= 0 && value <= 100;

/** Most recent complete session with at least ten published outcomes, if one
 * exists; otherwise use the latest positive complete sample and flag its size.
 * Ten is a practical display preference, not a statistical significance test.
 * Do not cherry-pick sections
 * with unredacted bins or accidentally include OVERALL alongside section rows.
 * Coverage metadata prevents using a truncated section list as a full term.
 */
export function chooseDistribution(profile) {
  const sections = Array.isArray(profile?.recentSections) ? profile.recentSections : [];
  const termList = [...new Set(sections.map(row => row.yearsession).filter(Boolean))].sort().reverse();
  let smallFallback=null;
  for (const session of termList) {
    const all = sections.filter(row => row.yearsession === session);
    const explicit = all.filter(row => row.section !== 'OVERALL');
    const chosen = explicit.length ? explicit : all;
    const detail = profile?.coverage?.sessionDetails?.find(item => item.yearsession === session);
    if (detail?.sectionsTotal && explicit.length && detail.sectionsTotal !== explicit.length) continue;
    const dist=distributionFromRows(chosen,session);
    if(!dist)continue;
    const candidate={...dist,yearLag:Math.max(0,new Date().getFullYear()-Number(session.slice(0,4)))};
    if(dist.n>=10)return candidate;
    if(!smallFallback)smallFallback=candidate;
  }
  return smallFallback;
}

export function percentileForGrade(dist,grade){
 return standingAtGrade(dist,grade)?.percentBelow??null;
}

/** Each item: {id,credits,average,distribution,fixedGrade?}.
 * `fixedGrade` null means automatically allocated; other values are known or pinned.
 * Returns explicit data gap reasons instead of fabricating missing percentiles.
 */
export function calculateGradePlan(items, target) {
  if (!Array.isArray(items) || !items.length || !validGrade(target)) return { status: 'empty' };
  if (items.some(x => !validCredits(x.credits) || (x.fixedGrade != null && !validGrade(x.fixedGrade)))) return { status: 'invalid' };
  const credits = items.reduce((sum, x) => sum + x.credits, 0);
  const withMean = items.filter(x => validGrade(x.average));
  const baselineComplete = withMean.length === items.length;
  const baseline = baselineComplete ? withMean.reduce((sum, x) => sum + x.credits * x.average, 0) / credits : null;
  const fixed = items.filter(x => x.fixedGrade != null);
  const flexible = items.filter(x => x.fixedGrade == null);
  const fixedPoints = fixed.reduce((sum, x) => sum + x.credits * x.fixedGrade, 0);
  const flexibleCredits = flexible.reduce((sum, x) => sum + x.credits, 0);
  const requiredFlexibleAverage = flexibleCredits ? (target * credits - fixedPoints) / flexibleCredits : null;
  const missing = flexible.filter(x => gradeAtPercentile(x.distribution,0.5)===null).map(x => x.id);
  const impossible = flexibleCredits ? requiredFlexibleAverage < -1e-8 || requiredFlexibleAverage > 100 + 1e-8 : false;
  const result = {status:'ready', credits, baseline, baselineComplete, baselineCovered:withMean.length,
    fixedCredits:credits-flexibleCredits, target, missing, impossible, requiredFlexibleAverage,
    percentile:null, feasibleCommon:false, achieved:null, rows:[], range:null};

  if (!flexible.length) {
    result.status = 'all-fixed';
    result.achieved = fixedPoints / credits;
  } else if (impossible) {
    result.status = 'impossible';
  } else if (missing.length) {
    result.status = 'missing';
  } else {
    const projected = p => (fixedPoints + flexible.reduce((sum, x) => sum + x.credits * gradeAtPercentile(x.distribution, p), 0)) / credits;
    const lo = projected(0), hi = projected(1);
    result.range = { min:lo, max:hi, q25:projected(0.25), median:projected(0.5), q75:projected(0.75) };
    if (target < lo - 1e-7 || target > hi + 1e-7) {
      result.status = 'outside-common';
    } else {
      let low = 0, high = 1;
      for (let i = 0; i < 54; i++) {
        const mid = (low + high) / 2;
        if (projected(mid) < target) low = mid;
        else high = mid;
      }
      // Quantile gaps are discontinuities: binary search may converge on
      // a jump without ever reaching the desired weighted target.
      const candidates=[0,1,low,high,(low+high)/2].map(p=>({p,grade:projected(p)})).sort((a,b)=>Math.abs(a.grade-target)-Math.abs(b.grade-target));
      const best=candidates[0];
      if(Math.abs(best.grade-target)>1e-6){
        result.status='outside-common';
        result.nearest={grade:best.grade,percentile:best.p*100};
      }else{
        result.percentile=best.p*100;
        result.feasibleCommon=true;
        result.achieved=best.grade;
      }
    }
  }
  result.rows = items.map(x => {
    const recommended = x.fixedGrade != null ? x.fixedGrade
      : result.feasibleCommon ? gradeAtPercentile(x.distribution, result.percentile / 100) : null;
    return { id:x.id, grade:recommended, fixed:x.fixedGrade != null,
      credits:x.credits, average:x.average, percentile:recommended == null ? null : percentileForGrade(x.distribution, recommended),
      percentileEvidence:recommended==null?null:standingAtGrade(x.distribution,recommended),
      distribution:x.distribution };
  });
  return result;
}
