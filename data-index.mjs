import { chooseDistribution } from './lib/planner.mjs';
export const SHARDS=128;
export const CATALOG_VERSION=4;
export function shardFor(key){
 let hash=2166136261;
 for(let i=0;i<key.length;i++)hash=Math.imul(hash^key.charCodeAt(i),16777619);
 return (hash>>>0)%SHARDS;
}
export function makeCatalog(localIndex){
    const instructors = {UBCV:[], UBCO:[]};
    const catalog = Object.entries(localIndex).map(([key, profile], index) => {
      const [campus, subject, course] = key.split(':');
      // Keep names separate from course records returned by Browse.
      const names=new Set((profile.recentSections || []).flatMap(row => row.educators || []));
      for (const name of names) {
        if (typeof name==='string' && name.trim()) instructors[campus].push([name.trim(),index]);
      }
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
    const catalogSubjects = {
      UBCV: [...new Set(catalog.filter(c => c.campus === 'UBCV').map(c => c.subject))].sort(),
      UBCO: [...new Set(catalog.filter(c => c.campus === 'UBCO').map(c => c.subject))].sort()
    };

 return {catalog,catalogSubjects,instructors};
}
