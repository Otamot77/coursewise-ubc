/** Accessible SVG charts with explicit pixel geometry: no percentage-height CSS bars. */
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const numeric = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const one = value => Number(value).toFixed(1);


/* Compact horizontal plots preserve every published band at mobile widths.
   Exact values remain visible and keyboard/touch accessible without a scroll pane. */
function compactBandPlot(labels, series, {title,ceiling,kind,cssClass,scrollClass,targetGrade=null}) {
  const w=340,left=53,right=276,top=29,step=series.length===2?31:kind==='count'?18:25,bottom=top+labels.length*step,h=bottom+8;
  const scale=Math.max(1,ceiling),suffix=kind==='percent'?'%':'';
  const targetEdges=[0,50,55,60,64,68,72,76,80,85,90,100];
  const targetIndex=targetGrade===null?-1:targetEdges.findIndex((v,i)=>i<11&&targetGrade>=v&&(targetGrade<targetEdges[i+1]||i===10));
  const grid=[0,.5,1].map(f=>{
    const x=left+(right-left)*f;
    return `<line x1="${x}" x2="${x}" y1="19" y2="${bottom}" stroke="var(--border)" stroke-dasharray="3 4"/><text x="${x}" y="12" font-size="10" text-anchor="middle" fill="var(--muted)">${Number((scale*f).toFixed(1))}${suffix}</text>`;
  }).join('');
  const rows=labels.map((label,i)=>{
    const y=top+i*step,highlight=i===targetIndex?`<rect class="distribution-target-guide" x="1" y="${y-5}" width="338" height="${step}" rx="4" fill="var(--accent-soft)" aria-label="Target grade ${targetGrade}% in ${esc(label)} band"/>`:'';
    return highlight+`<text x="3" y="${y+(series.length===2?12:10)}" font-size="10.5" fill="var(--muted)">${esc(label)}</text>`+series.map((s,j)=>{
      const v=s.values[i],missing=v==null,lower=s.incomplete?.[i],by=y+j*13,bw=missing?0:Math.max(0,v/scale*(right-left)),col=s.color||(i<targetIndex?'var(--low-bar)':'var(--accent)'),value=missing?'N/A':(lower?'≥':'')+(kind==='percent'?v.toFixed(1)+'%':v.toLocaleString()),description=(s.name?s.name+' · ':'')+label+': '+value+(kind==='percent'&&Number.isSafeInteger(s.counts?.[i])?' ('+s.counts[i].toLocaleString()+' outcomes)':'');
      const barClass=kind==='count'?'distribution-svg-bar':series.length===2?'grouped-grade-bar':'instructor-dist-bar';
      return `<g tabindex="0" role="group" aria-label="${esc(description)}" class="compact-band-group"><title>${esc(description)}</title><rect x="${left}" y="${by}" width="${bw}" height="10" rx="2" class="${barClass}" data-bin="${i}" data-series="${s.index??j}" ${missing?'':kind==='count'?`data-count="${v}"`:`data-percent="${v.toFixed(2)}"`} fill="${col}" ${lower?'stroke="var(--ink)" stroke-dasharray="3 2"':''}/><text x="336" y="${by+9}" text-anchor="end" font-size="10" fill="${missing?'var(--muted)':col}">${esc(value)}</text></g>`;
    }).join('');
  }).join('');
  return `<div class="${scrollClass} compact-chart"><svg class="${cssClass}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title>${grid}${rows}</svg><output class="chart-point-detail" aria-live="polite"></output></div>`;
}

/** Bins are the validated public UBC grade-count bins from aggregateDistributions(). */
export function gradeDistributionSvg(bins, title='Published student counts by grade range', {targetGrade=null,compact=false}={}) {
  if (!Array.isArray(bins) || bins.length !== 11) return '<p class="notice-text">No published grade counts for this selection.</p>';
  const max = Math.max(1, ...bins.map(b => numeric(b.value) ?? 0));
  const niceMax = Math.max(1, Math.ceil(max / 5) * 5);
  if(compact)return compactBandPlot(bins.map(b=>b.key),[{values:bins.map(b=>numeric(b.value)),incomplete:bins.map(b=>b.incomplete)}],{title,ceiling:niceMax,kind:'count',cssClass:'grade-distribution-svg',scrollClass:'grade-svg-scroll',targetGrade});
  const baseY=314, plotH=252, x0=52, step=80, width=945;
  const edges=[0,50,55,60,64,68,72,76,80,85,90,100];
  const target=Number(targetGrade);
  const validTarget=targetGrade!==null&&Number.isFinite(target)&&target>=0&&target<=100;
  const markerIndex=edges.findIndex((e,i)=>i<11&&target>=e&&(target<edges[i+1]||i===10));
  const grid = [0, .25, .5, .75, 1].map(frac => {
    const y = (baseY - frac * plotH).toFixed(2);
    return `<line x1="49" x2="938" y1="${y}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="${frac === 0 ? '0' : '4 5'}"/><text x="40" y="${Number(y)+4}" text-anchor="end" font-size="16" fill="var(--muted)">${Math.round(niceMax * frac)}</text>`;
  }).join('');
  const bars = bins.map((band, i) => {
    const x=x0+i*step;
    const count=numeric(band.value);
    const h=count == null ? 0 : Math.max(0, count/niceMax * plotH);
    const y=baseY-h;
    const display = count == null ? 'N/A' : `${band.incomplete ? '≥ ' : ''}${count.toLocaleString()}`;
    const fill = band.incomplete ? 'url(#cw-partial-bar)' : validTarget&&i<markerIndex?'var(--low-bar)':'var(--accent)';
    const bar = count == null
      ? `<rect x="${x}" y="294" width="68" height="20" rx="3" fill="url(#cw-missing-bar)"/>`
      : h > 0 ? `<rect class="distribution-svg-bar" data-count="${count}" x="${x}" y="${y.toFixed(2)}" width="68" height="${h.toFixed(2)}" rx="3" fill="${fill}"><title>${esc(band.range)}: ${esc(display)} students</title></rect>` : '';
    const labelY=count == null ? 286 : Math.max(27,y-8);
    return `<g>${bar}<text x="${x+34}" y="${labelY.toFixed(2)}" text-anchor="middle" fill="var(--accent)" font-size="15" font-weight="500">${esc(display)}</text><text x="${x+34}" y="340" text-anchor="middle" font-size="16" font-weight="500" fill="var(--muted)">${esc(band.key)}</text><text x="${x+34}" y="362" text-anchor="middle" font-size="16" fill="var(--muted)">${esc(band.label)}</text></g>`;
  }).join('');
  const fraction=validTarget?(target-edges[markerIndex])/(edges[markerIndex+1]-edges[markerIndex]):0;
  const markerX=x0+markerIndex*step-6+step*fraction;
  const cx=Math.max(43,Math.min(width-43,markerX));
  const marker=validTarget ? `<g class="distribution-target-guide" role="img" aria-label="Target grade ${target}%"><line x1="${markerX}" x2="${markerX}" y1="43" y2="${baseY}" stroke="var(--ink)" stroke-width="2" stroke-dasharray="6 5"/><circle cx="${markerX}" cy="43" r="5" fill="var(--ink)"/><rect x="${cx-40}" y="1" width="80" height="32" rx="9" fill="var(--accent)"/><text x="${cx}" y="23" text-anchor="middle" font-size="18" font-weight="650" fill="var(--on-accent)">${target}%</text></g>` : '';
  return `<div class="grade-svg-scroll"><svg class="grade-distribution-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 370" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title><defs><pattern id="cw-partial-bar" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><rect width="9" height="9" fill="var(--accent-soft)"/><rect width="4" height="9" fill="var(--accent)"/></pattern><pattern id="cw-missing-bar" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="var(--border)"/><rect width="3" height="8" fill="var(--muted)"/></pattern></defs>${grid}${bars}${marker}</svg></div>`;
}

/** Course-average history, not individual marks. Y axis is explicitly labeled and scaled. */
export function historyTrendSvg(history, title='Historical course averages') {
  const rows=(Array.isArray(history) ? history : []).filter(r => numeric(r.average) != null && typeof r.yearsession==='string').slice(-24);
  if (!rows.length) return '<p class="notice-text">No historical course averages published.</p>';
  const low=Math.min(...rows.map(r=>r.average)), high=Math.max(...rows.map(r=>r.average));
  let minY=Math.max(0, Math.floor((low-4)/5)*5), maxY=Math.min(100,Math.ceil((high+4)/5)*5);
  if(maxY-minY<10){minY=Math.max(0,minY-5);maxY=Math.min(100,maxY+5);}
  const left=47,right=614,top=24,bottom=165;
  const y=value=>bottom-(value-minY)/Math.max(1,maxY-minY)*(bottom-top);
  const x=i=>left+(rows.length===1?(right-left)/2:i*(right-left)/(rows.length-1));
  const grid=[minY,(minY+maxY)/2,maxY].map(v=>`<line x1="${left}" x2="${right}" y1="${y(v).toFixed(2)}" y2="${y(v).toFixed(2)}" stroke="var(--border)" stroke-dasharray="3 5"/><text x="${left-10}" y="${(y(v)+4).toFixed(2)}" text-anchor="end" font-size="11" fill="var(--muted)">${one(v)}%</text>`).join('');
  const points=rows.map((r,i)=>`${x(i).toFixed(2)},${y(r.average).toFixed(2)}`).join(' ');
  const step=Math.max(1,Math.ceil(rows.length/6));
  const marks=rows.map((r,i)=>{
    const cx=x(i), cy=y(r.average);
    // Keep the tooltip within the SVG viewport, including first and last points.
    const tipX=Math.max(7,Math.min(640-135,cx-62));
    const tipY=cy>90?cy-66:cy+18;
    const label=esc(`${r.yearsession}: ${one(r.average)}%`);
    const tick=i===0||i===rows.length-1||i%step===0 ? `<text x="${cx.toFixed(2)}" y="190" text-anchor="middle" font-size="10" fill="var(--muted)">${esc(r.yearsession)}</text>` : '';
    return `<g class="history-point" tabindex="0" role="group" aria-label="${label}">
      <line class="history-hover-guide" x1="${cx.toFixed(2)}" x2="${cx.toFixed(2)}" y1="${cy.toFixed(2)}" y2="${bottom}" stroke="var(--accent)" stroke-width="1.5" stroke-dasharray="3 4"/>
      <circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${i===rows.length-1?5:3.6}" fill="${i===rows.length-1?'var(--accent)':'var(--accent)'}" stroke="var(--surface)" stroke-width="1.5"/>
      <circle class="history-point-hit" cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="12" fill="transparent"/>
      ${tick}<g class="history-hover-tooltip" aria-hidden="true" transform="translate(${tipX.toFixed(2)} ${tipY.toFixed(2)})">
        <rect x="0" y="0" width="127" height="49" rx="9" fill="var(--tooltip-bg)"/>
        <circle cx="13" cy="15" r="3" fill="var(--accent)"/>
        <text x="23" y="19" font-size="11" font-weight="650" fill="var(--tooltip-ink)">${esc(r.yearsession)}</text>
        <text x="12" y="39" font-size="15" font-weight="750" fill="var(--tooltip-ink)">${one(r.average)}% <tspan font-size="10" font-weight="500" fill="var(--tooltip-ink)">average</tspan></text>
      </g></g>`;
  }).join('');
  return `<div class="history-svg-scroll"><svg class="course-history-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 206" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title>${grid}<polyline fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${points}"/>${marks}</svg></div>`;
}

/** Small, legible trend for saved courses. */
export function compactTrendSvg(history,points=false) {
  const rows=(Array.isArray(history)?history:[]).filter(r=>numeric(r.average)!=null).slice(-12);
  if(!rows.length)return '';
  const lo=Math.max(0,Math.min(...rows.map(x=>x.average))-3);
  const hi=Math.min(100,Math.max(...rows.map(x=>x.average))+3);
  const coords=rows.map((r,i)=>`${8+(rows.length===1?60:i*120/(rows.length-1))},${34-(r.average-lo)/(hi-lo||1)*27}`).join(' ');
  return `<svg class="course-mini-trend" viewBox="0 0 136 42" role="img" aria-label="Historical course mean trend"><polyline fill="none" stroke="var(--accent)" stroke-width="${points?1:2.6}" stroke-linecap="round" stroke-linejoin="round" points="${coords}"/>${points?coords.split(' ').map((xy,i)=>{
    const [x,y]=xy.split(','),last=i===rows.length-1;
    return `<circle cx="${x}" cy="${y}" r="${last?3:1.5}" stroke="var(--accent)" stroke-width="${last?2:1}" fill="${last?'var(--cw-bg)':'var(--accent)'}"><title>${esc(rows[i].yearsession)} · ${one(rows[i].average)}%</title></circle>`;
  }).join(''):''}</svg>`;
}

/** Instructor grade distributions use explicit SVG rectangles, not CSS percentage heights.
 * Use the SAME scaleMax for each instructor in a side-by-side comparison.
 */
export function instructorDistributionSvg(percentages, counts=[], {scaleMax=null, title='Historical instructor grade distribution',compact=false}={}) {
  if (!Array.isArray(percentages) || percentages.length !== 11 || percentages.some(v=>numeric(v)==null || v<0 || v>100)) {
    return '<p class="notice-text">No complete published grade distribution.</p>';
  }
  const scale = Math.max(1, scaleMax == null ? Math.max(...percentages,1) : Number(scaleMax));
  const ceiling = Math.max(5, Math.ceil(scale/5)*5);
  if(compact)return compactBandPlot(['<50','50–54','55–59','60–63','64–67','68–71','72–75','76–79','80–84','85–89','90–100'],[{values:percentages,counts}],{title,ceiling,kind:'percent',cssClass:'instructor-dist-svg',scrollClass:'instructor-dist-scroll'});
  // Designed for 3-up cards: an SVG width of 482 instead of 870 prevents
  // 50%-scaled labels and makes horizontal scrollbars unnecessary.
  const width = 482, bottom = 158, height = 123, left = 45, step = 39, barWidth = 22;
  const grid=[0,.5,1].map(frac=>{
    const gy=bottom-frac*height;
    return `<line x1="36" x2="475" y1="${gy.toFixed(1)}" y2="${gy.toFixed(1)}" stroke="var(--border)" stroke-dasharray="${frac===0?'0':'4 5'}"/><text x="31" y="${(gy+4).toFixed(1)}" text-anchor="end" font-size="12" fill="var(--muted)">${(ceiling*frac).toFixed(0)}%</text>`;
  }).join('');
  const labels=['<50','50–54','55–59','60–63','64–67','68–71','72–75','76–79','80–84','85–89','90–100'];
  const shortLabels=['<50','50–54','55–59','60–63','64–67','68–71','72–75','76–79','80–84','85–89','90+'];
  const bars=percentages.map((pct,i)=>{
    const bx=left+i*step;
    const bh=pct/ceiling*height;
    const count=Number.isSafeInteger(counts?.[i])?counts[i].toLocaleString():'unavailable';
    const desc=`${labels[i]}: ${pct.toFixed(1)}% of published outcomes (${count} students)`;
    return `<g class="instructor-dist-group" role="group" tabindex="0" aria-label="${esc(desc)}"><title>${esc(desc)}</title><rect class="instructor-dist-bar" data-percent="${pct.toFixed(2)}" x="${bx}" y="${(bottom-bh).toFixed(2)}" width="${barWidth}" height="${bh.toFixed(2)}" rx="3" fill="var(--accent)"/>
      ${pct>=3?`<text x="${bx+barWidth/2}" y="${Math.max(19,bottom-bh-7).toFixed(2)}" text-anchor="middle" font-size="11.5" fill="var(--accent)" font-weight="700">${Math.round(pct)}%</text>`:''}
      <text x="${bx+barWidth/2}" y="179" text-anchor="middle" font-size="11" fill="var(--muted)">${esc(shortLabels[i])}</text></g>`;
  }).join('');
  return `<div class="instructor-dist-scroll"><svg class="instructor-dist-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 190" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title>${grid}${bars}</svg></div>`;
}

/** Historical instructor-attributed section means plotted against the published
 * course term means. Correlation is descriptive; selection and co-teaching matter.
 */
export function instructorTimelineSvg(instructorHistory, courseHistory=[]) {
  const sections=(Array.isArray(instructorHistory)?instructorHistory:[]).filter(r=>numeric(r.average)!=null&&/^\d{4}[WS]$/.test(r.session)).slice(-18);
  if (!sections.length) return '<p class="notice-text">No section averages available to plot.</p>';
  const course=new Map((Array.isArray(courseHistory)?courseHistory:[]).map(r=>[r.yearsession,r.average]));
  const all=[...sections.map(r=>r.average),...sections.map(r=>course.get(r.session)).filter(v=>numeric(v)!=null)];
  const lo=Math.max(0,Math.floor((Math.min(...all)-5)/5)*5);
  const hi=Math.min(100,Math.ceil((Math.max(...all)+5)/5)*5);
  const bottom=166,top=22,left=50,right=590,width=640;
  const y=v=>bottom-(v-lo)/Math.max(1,hi-lo)*(bottom-top);
  const x=i=>left+(sections.length===1?(right-left)/2:(right-left)*i/(sections.length-1));
  const grid=[lo,(lo+hi)/2,hi].map(v=>`<line x1="${left}" x2="${right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--border)" stroke-dasharray="4 5"/><text x="${left-8}" y="${(y(v)+4).toFixed(1)}" font-size="12" text-anchor="end" fill="var(--muted)">${one(v)}%</text>`).join('');
  const instructorPoints=sections.map((r,i)=>`${x(i).toFixed(2)},${y(r.average).toFixed(2)}`).join(' ');
  const coursePoints=sections.map((r,i)=>({i,avg:course.get(r.session)}));
  const segments=[];let current=[];
  for(const pair of coursePoints){
    if(numeric(pair.avg)!=null) current.push(`${x(pair.i).toFixed(2)},${y(pair.avg).toFixed(2)}`);
    else {if(current.length>1)segments.push(current.join(' '));current=[];}
  }
  if(current.length>1)segments.push(current.join(' '));
  const points=sections.map((r,i)=>{
    const cx=x(i),cy=y(r.average),reference=course.get(r.session);
    const details=`${r.session}: recorded instructor section mean ${one(r.average)}%${numeric(reference)!=null?`; course mean ${one(reference)}%`:''} (${r.sections} sections)`;
    return `<g class="instructor-timeline-point" tabindex="0" role="group" aria-label="${esc(details)}"><title>${esc(details)}</title><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/>${numeric(reference)!=null?`<circle cx="${cx.toFixed(1)}" cy="${y(reference).toFixed(1)}" r="4" fill="var(--muted)" stroke="var(--surface)" stroke-width="1.5"/>`:''}${i%Math.max(1,Math.ceil(sections.length/7))===0||i===sections.length-1?`<text x="${cx.toFixed(1)}" y="190" font-size="10" text-anchor="middle" fill="var(--muted)">${esc(r.session)}</text>`:''}</g>`;
  }).join('');
  return `<div class="history-svg-scroll"><svg class="instructor-timeline-svg" viewBox="0 0 ${width} 219" role="img" aria-label="Instructor section means compared with course term means"><title>Instructor section means compared with course term means</title>${grid}${segments.map(s=>`<polyline fill="none" stroke="var(--muted)" stroke-width="2.5" stroke-dasharray="6 4" points="${s}"/>`).join('')}<polyline fill="none" stroke="var(--accent)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${instructorPoints}"/>${points}<g aria-hidden="true"><line x1="57" x2="78" y1="210" y2="210" stroke="var(--accent)" stroke-width="3"/><text x="83" y="214" font-size="11" fill="var(--muted)">Instructor sections</text><line x1="247" x2="268" y1="210" y2="210" stroke="var(--muted)" stroke-width="3" stroke-dasharray="5 3"/><text x="273" y="214" font-size="11" fill="var(--muted)">Whole-course term mean</text></g></svg></div>`;
}

/** Adjacent bars on a single shared percent axis. Unpublished series are not zeros. */
export function groupedInstructorDistributionSvg(series,{compact=false,thresholdIndex=null}={}){
 const valid=(Array.isArray(series)?series:[]).slice(0,2).map((s,i)=>({...s,index:i})).filter(s=>Array.isArray(s.percentages)&&s.percentages.length===11&&s.percentages.every(v=>Number.isFinite(v)&&v>=0&&v<=100));
 if(!valid.length)return '<p class="notice-text">No complete published distributions to plot.</p>';
 const names=valid.map(s=>s.name).join(' and '), labels=['<50','50–54','55–59','60–63','64–67','68–71','72–75','76–79','80–84','85–89','90–100'];
 const ceiling=Math.max(5,Math.ceil(Math.max(...valid.flatMap(s=>s.percentages))/5)*5),left=40,bottom=205,height=170,step=49,bw=16,width=588;
 if(compact)return compactBandPlot(labels,valid.map(s=>({name:s.name,values:s.percentages,counts:s.counts,index:s.index,color:s.index===0?'var(--compare-a)':'var(--compare-b)'})),{title:'Historical grade distributions for '+names,ceiling,kind:'percent',cssClass:'grouped-instructor-svg',scrollClass:'grouped-chart-scroll'})+(valid.length<(series?.length||0)?'<p class="notice-text">An instructor without a complete published distribution is omitted from the chart, not plotted as zero.</p>':'');
 const lineX=left+thresholdIndex*step;
 const guide=Number.isInteger(thresholdIndex)?`<line x1="${lineX}" x2="${lineX}" y1="12" y2="${bottom}" stroke="var(--ink)" stroke-dasharray="3 3"/>`:'';
 const grid=[0,.25,.5,.75,1].map(frac=>{const y=bottom-frac*height;return `<line x1="36" x2="583" y1="${y}" y2="${y}" stroke="var(--border)" stroke-dasharray="${frac===0?'0':'3 4'}"/><text x="33" y="${y+4}" font-size="11" text-anchor="end" fill="var(--muted)">${Number((ceiling*frac).toFixed(1))}%</text>`}).join('');
 const bars=labels.map((label,i)=>{const center=left+i*step+step/2;return valid.map((s,idx)=>{const pct=s.percentages[i],h=pct/ceiling*height,x=center-(valid.length===2?bw+2:bw/2)+idx*(bw+4),color=s.index===0?'var(--compare-a)':'var(--compare-b)',count=Number.isSafeInteger(s.counts?.[i])?s.counts[i].toLocaleString():'unavailable',desc=s.name+' · '+label+': '+pct.toFixed(1)+'% ('+count+' outcomes)';return `<g tabindex="0" role="group" aria-label="${esc(desc)}"><title>${esc(desc)}</title><rect class="grouped-grade-bar" data-series="${s.index}" data-bin="${i}" data-percent="${pct.toFixed(2)}" x="${x}" y="${bottom-h}" width="${bw}" height="${h}" rx="2" fill="${color}"/>${pct>=3?`<text x="${x+bw/2}" y="${bottom-h-6}" text-anchor="middle" font-size="10" font-weight="650" fill="${color}">${pct.toFixed(0)}%</text>`:''}</g>`}).join('')+`<text x="${center}" y="224" text-anchor="middle" font-size="10" fill="var(--muted)">${esc(label)}</text>`}).join('');
 return `<div class="grouped-chart-scroll"><svg class="grouped-instructor-svg" viewBox="0 0 ${width} 237" role="img" aria-label="Historical grade distributions for ${esc(names)}"><title>Share of published outcomes by grade band</title>${grid}${bars}${guide}</svg></div>${valid.length<(series?.length||0)?'<p class="notice-text">An instructor without a complete published distribution is omitted from the chart, not plotted as zero.</p>':''}`;
}
