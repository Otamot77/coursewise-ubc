import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
process.env.NODE_ENV='test';
const {server}=await import('../server.mjs');
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const firstStaticStart=performance.now();const firstStatic=await fetch(base+'/assets/app.mjs');await firstStatic.arrayBuffer();assert.equal(firstStatic.headers.get('server-timing'),null,'Static asset must not initialize historical archive');const firstStaticMs=performance.now()-firstStaticStart;
const healthStart=performance.now();const healthResponse=await fetch(base+'/api/health');const health=await healthResponse.json();console.log('CW_PERF '+JSON.stringify({firstStaticMs,firstDataMs:performance.now()-healthStart,archiveTiming:healthResponse.headers.get('server-timing')}));
assert.ok(health.indexedCourses>20000,'Full real grade archive is required');
await mkdir('preview-screenshots',{recursive:true});
for(const route of ['/','/assets/app.mjs','/api/course?campus=UBCV&subject=CPSC&course=110','/api/course-search?campus=UBCV&q=CPSC11&mode=autocomplete','/api/catalog?campus=UBCV']){const times=[];for(let i=0;i<6;i++){const started=performance.now(),r=await fetch(base+route);await r.arrayBuffer();assert.ok(r.ok);times.push(performance.now()-started)}times.sort((a,b)=>a-b);console.log('CW_PERF '+JSON.stringify({route,samples:times.length,medianMs:(times[2]+times[3])/2,maxMs:times[5]}))}
const browser=await chromium.launch({headless:true});
try{
for(const [name,viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]){
 const context=await browser.newContext({viewport,colorScheme:'dark',hasTouch:name==='mobile'});const page=await context.newPage();const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const visual=async(label)=>{const jpg=await page.screenshot({type:'jpeg',quality:55,fullPage:false});const base64=jpg.toString('base64');const chunks=base64.match(/.{1,12000}/g)||[];chunks.forEach((chunk,i)=>console.log('CW_SCREEN '+name+'-'+label+' '+i+'/'+chunks.length+' '+chunk))};
 const check=async(label,route)=>{await page.goto(base+route);await page.locator('[data-page].is-active').waitFor();assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>[...document.fonts].some(f=>f.family.includes('Geist')&&f.status==='loaded')),'Geist must actually load');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),name+' '+label+' overflows viewport');assert.ok(await page.evaluate(()=>document.querySelector('.site-header').getBoundingClientRect().bottom<=document.querySelector('[data-page].is-active').getBoundingClientRect().top+2),name+' header overlaps content');await page.screenshot({path:'preview-screenshots/'+name+'-'+label+'-dark.png',fullPage:true});await page.selectOption('#appearance','light');assert.equal(await page.locator('html').getAttribute('data-theme'),'light');await page.screenshot({path:'preview-screenshots/'+name+'-'+label+'-light.png',fullPage:true});await page.selectOption('#appearance','system');assert.equal(await page.locator('html').getAttribute('data-theme'),'dark')};
 await check('home','/');assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+2),'Homepage must fit viewport');assert.ok(await page.evaluate(()=>{
   const hero=document.querySelector('.home-center').getBoundingClientRect();
   const mountains=document.querySelector('#ridges').getBoundingClientRect();
   return hero.top>document.querySelector('.site-header').getBoundingClientRect().bottom &&
     hero.bottom<mountains.top && Math.abs(hero.x+hero.width/2-innerWidth/2)<2 &&
     document.querySelectorAll('#ridges linearGradient').length===2;
 }),'Search is centred above both histogram layers');
 assert.ok(await page.locator('.desktop-nav>a[data-nav=explore]').isVisible(),name+' Browse navigation visible');await visual('home-dark');await page.selectOption('#appearance','light');await visual('home-light');await page.selectOption('#appearance','system');
 await page.locator('.nav-more summary').click();assert.equal(await page.locator('.nav-more').getAttribute('open'),'');await page.locator('#home-heading').click();assert.equal(await page.locator('.nav-more').getAttribute('open'),null);await page.locator('.nav-more summary').click();await page.keyboard.press('Escape');assert.equal(await page.locator('.nav-more').getAttribute('open'),null);await page.fill('#homeCode','CPSC11');await page.waitForFunction(()=>document.querySelector('#homeMessage .course-suggestion')?.textContent.includes('CPSC 110'));await visual('autocomplete');await page.screenshot({path:'preview-screenshots/'+name+'-autocomplete.png'});assert.equal(await page.locator('#homeMessage .suggestion-evidence').count(),0);assert.ok(await page.locator('#homeMessage .suggestion-code').count());if(name==='mobile'){await page.locator('#homeMessage .course-suggestion').first().tap()}else{await page.locator('#homeMessage .course-suggestion').first().click()}await page.waitForURL('**/course?**');
 await page.locator('#course-distribution').waitFor();
 assert.equal(await page.locator('[data-course-view=grades]').getAttribute('aria-current'),'page');
 await page.goto(base+'/');await page.fill('#homeCode','CPSC11');await page.locator('#homeMessage .course-suggestion').first().waitFor();await page.locator('#home-heading').click();assert.equal(await page.locator('#homeCode').getAttribute('aria-expanded'),'false');await page.fill('#homeCode','CPSC 110');await page.locator('#homeMessage .course-suggestion').first().waitFor();await page.locator('#homeCode').press('ArrowDown');assert.ok(await page.evaluate(()=>document.activeElement.classList.contains('course-suggestion')));await page.keyboard.press('Enter');await page.waitForURL('**/course?**');
 await page.locator('#course-distribution').waitFor();
 assert.equal(await page.locator('[data-course-view=grades]').getAttribute('aria-current'),'page');
 await page.click('#courseInfo');
 const details = page.locator('#calendarDialog');
 assert.ok(await details.isVisible());
 assert.match(await details.innerText(), /CPSC 110/);
 assert.ok(await details.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 await page.keyboard.press('Escape');
 assert.ok(await details.isHidden());
 assert.ok(await page.locator('#courseInfo').evaluate(el=>el===document.activeElement));
 // Submitting a visible exact suggestion must reuse the completed search.
 await page.goto(base+'/');
 let searches=0;
 const countSearch=request=>{if(request.url().includes('/api/course-search?'))searches++};
 page.on('request',countSearch);
 await page.fill('#homeCode','CPSC 110');
 await page.locator('#homeMessage .course-suggestion').first().waitFor();
 await page.press('#homeCode','Enter');
 await page.locator('#course-distribution').waitFor();
 page.off('request',countSearch);
 assert.equal(searches,1,'Enter repeated the exact lookup');
 await page.click('[data-course-view=instructors]');
 await page.locator('.roster-table').waitFor();assert.equal(await page.locator('.roster-table thead th').count(),6);assert.equal(await page.locator('.roster-link').count(),3);
 assert.equal(await page.locator('.roster-link').first().evaluate(e=>getComputedStyle(e).fontWeight),'400');
 assert.equal(await page.locator('.change-positive').count(),1);
 assert.equal(await page.locator('.change-negative').count(),2);
 await page.selectOption('[data-instructor-period]','recent');
 assert.ok(await page.locator('[data-instructor-sort]').isVisible());
 await page.selectOption('[data-instructor-sort]','name');
 await page.fill('[data-instructor-query]','Nick Bradley');
 assert.equal(await page.locator('.roster-link').count(),1);
 await page.selectOption('[data-instructor-period]','2025W');
 await page.click('[data-sort-instructor=mean]');
 const searchControls=await page.locator('#reportCode,#reportCampus,#reportForm button').evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return {y:r.y,h:r.height}}));assert.ok(searchControls.every(c=>Math.abs(c.y-searchControls[0].y)<1&&Math.abs(c.h-searchControls[0].h)<1),'Report search controls must align: '+JSON.stringify(searchControls));assert.ok(await page.locator('.roster-link').count());assert.equal(await page.locator('.grade-grid .grade-controls').count(),0);await page.locator('[data-course-view=grades]').click();await page.locator('.grade-grid .grade-controls').waitFor();assert.equal(await page.locator('.instructor-panel').count(),0);await page.locator('[data-passport-number]').fill('85');await page.locator('[data-passport-number]').press('Tab');assert.equal(await page.locator('[data-passport-target]').inputValue(),'85');if(name==='mobile')assert.ok(await page.locator('.grade-svg-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+2));assert.equal(new URL(page.url()).searchParams.get('view'),null);assert.equal(await page.locator('[data-passport-standing] strong').textContent(),'37.1%');
 await page.click('[data-rank-mode=Percentile]');
 await page.fill('[data-passport-number]','75');
 assert.match(await page.locator('[data-passport-standing]').textContent(),/Estimated grade at percentile 75/);
 await page.click('[data-rank-mode=Grade]');
 assert.equal(await page.locator('[data-passport-number]').inputValue(),'85');
 await visual('grades');await page.screenshot({path:'preview-screenshots/'+name+'-grades.png',fullPage:true});await page.locator('[data-course-view=history]').click();await page.locator('#historical-trends').waitFor();assert.equal(await page.locator('.distribution-panel').count(),0);await visual('history');await page.screenshot({path:'preview-screenshots/'+name+'-history.png',fullPage:true});await page.goBack();await page.locator('.grade-grid .grade-controls').waitFor();await page.goBack();await page.locator('.roster-link').first().waitFor();assert.ok(await page.locator('.roster-table').evaluate(t=>t.clientWidth>=document.querySelector('.view-tabs').clientWidth-1));
 await page.locator('.roster-table').scrollIntoViewIfNeeded();await visual('instructors-dark');await page.evaluate(()=>scrollTo(0,0));assert.ok(await page.evaluate(()=>{const t=document.querySelector('.standalone-course .course-title-block small');return t.scrollWidth<=t.clientWidth+1&&getComputedStyle(t).whiteSpace==='normal'||innerWidth>800}),'mobile course title must wrap');assert.ok(await page.locator('meter').count());await page.screenshot({path:'preview-screenshots/'+name+'-course-dark.png',fullPage:true});await visual('course-dark');
 const picks=page.locator('[data-instructor-pick]');if(await picks.count()>=2){await picks.nth(0).click();await picks.nth(1).click();await page.locator('.pair').waitFor();assert.equal(await page.locator('.pair-column').count(),2);await page.locator('.grouped-instructor-svg').waitFor();assert.equal(await page.locator('.grouped-instructor-svg').count(),1);assert.equal(await page.locator('.pair-column .instructor-dist-svg').count(),0);await page.locator('.grouped-comparison-plot').scrollIntoViewIfNeeded();assert.equal(await page.locator('#selected-instructor-comparison .grouped-instructor-svg').count(),1);assert.equal(await page.locator('.instructor-feature').count(),0);assert.deepEqual(await page.locator('.pair-heading b').allTextContents(),['42.9%','36.1%']);
 await page.selectOption('[data-instructor-threshold]','90');
 assert.notEqual(await page.locator('.pair-heading b').first().textContent(),'42.9%');
 await page.selectOption('[data-instructor-threshold]','85');
 await visual('grouped-comparison');await page.screenshot({path:'preview-screenshots/'+name+'-grouped-comparison.png'});if(name==='mobile'){assert.equal(await page.locator('.grouped-grade-bar').count(),22);assert.ok(await page.locator('.grouped-chart-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+2),'All mobile comparison bands must fit without horizontal scrolling')}await page.locator('[data-instructor-toggle-compare]').click();await page.locator('.roster-link').first().waitFor()}
 await page.locator('[data-instructor-report]').first().click();await page.locator('#instructor-report').waitFor();assert.equal(await page.locator('.instructor-roster').count(),0);assert.equal(await page.locator('.section-record').count(),2);
 await page.selectOption('[data-instructor-section]','2025W:101');
 assert.equal(await page.locator('[data-instructor-section]').inputValue(),'2025W:101');
 await page.click('[data-rank-mode=Percentile]');
 assert.match(await page.locator('[data-passport-standing]').textContent(),/Estimated grade/);
 await page.click('[data-rank-mode=Grade]');
 await page.selectOption('[data-instructor-section]','');
 assert.equal(await page.locator('[data-passport-standing] strong').textContent(),'42.9%');
 await visual('instructor-history');await page.screenshot({path:'preview-screenshots/'+name+'-instructor-history.png',fullPage:true});await page.locator('[data-instructor-close]').click();await page.locator('.roster-link').first().waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),name+' course overflows viewport');
 await page.selectOption('#appearance','light');await page.screenshot({path:'preview-screenshots/'+name+'-course-light.png',fullPage:true});await visual('course-light');await page.selectOption('#appearance','system');
 await page.click('.save-mark');
 await page.goto(base+'/');await page.locator('#recentCourseLinks .course-suggestion').first().waitFor();
 await page.click('#bookmarks summary');
 await page.click('#bookmarks a');
 await page.waitForSelector('.save-mark[aria-pressed=true]');
 await page.keyboard.press('Control+k');
 assert.ok(await page.locator('#reportCode').evaluate(e=>e===document.activeElement));
 await page.fill('#reportCode','Nick Bradley');
 await page.locator('#reportMessage .course-suggestion').filter({hasText:'CPSC 110'}).click();
 await page.waitForSelector('#instructor-report');
 assert.equal(await page.textContent('#instructor-report-heading'),'Nick Bradley');
 await check('browse','/explore');await page.locator('.catalog-card').first().waitFor();const filter=page.locator('.filter-menu');await filter.locator('summary').click();assert.ok(await filter.getAttribute('open')!==null);await visual('filters-open');if(name==='mobile')await page.locator('#browseMin85').tap();else await page.locator('#browseMin85').click();await page.selectOption('#browseMin85','20');await page.locator('#browseMaxRange').focus();await page.selectOption('#browseMaxRange','15');await page.locator('#browseRecentComplete').check();await page.waitForFunction(()=>document.querySelector('#catalogStatus').textContent.includes('matching course'));assert.ok(await filter.getAttribute('open')!==null,'Filters must remain open after changing multiple options');assert.equal(await page.locator('#filterCount').textContent(),'3');assert.equal(await page.inputValue('#browseMaxRange'),'15');assert.ok(await page.locator('#browseRecentComplete').isChecked());assert.ok(await filter.locator('.filter-content').evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1}),'Filter panel must stay within viewport');await visual('filters-changed');await page.screenshot({path:'preview-screenshots/'+name+'-filters-changed.png'});await page.locator('[data-filter-done]').click();assert.equal(await filter.getAttribute('open'),null);await filter.locator('summary').click();assert.equal(await page.inputValue('#browseMin85'),'20');await page.locator('[data-filter-clear]').click();await page.waitForFunction(()=>document.querySelector('#catalogStatus').textContent.includes('matching course'));assert.ok(await filter.getAttribute('open')!==null,'Reset must keep filters open');await page.locator('[data-filter-done]').click();assert.ok(await page.locator('.catalog-card .catalog-consistency').count());await visual('browse-dark');await page.selectOption('#appearance','light');await visual('browse-light');await page.selectOption('#appearance','system');await page.fill('#browseSearch','CPEN 221');await page.waitForFunction(()=>document.querySelector('.catalog-card')?.textContent.includes('CPEN 221'));await page.locator('.catalog-card').first().click();await page.waitForURL('**/course?**');await page.goto(base+'/explore');assert.equal(await page.inputValue('#browseSearch'),'CPEN 221');
 await page.goto(base+'/course?campus=UBCV&subject=CPEN&course=211&view=grades');await page.locator('[data-passport-number]').waitFor();await page.locator('[data-filter-session]').selectOption('2025W');await page.locator('[data-passport-number]').fill('100');await page.locator('[data-passport-number]').press('Tab');assert.equal(await page.locator('[data-passport-standing] strong').textContent(),'0.0%');assert.match(await page.locator('[data-passport-standing]').textContent(),/100\.0% scored below.*Above every recorded grade/);await page.locator('[data-passport-standing]').scrollIntoViewIfNeeded();await page.screenshot({path:'preview-screenshots/'+name+'-cpen211-100-percentile.png'});await visual('cpen211-100-percentile');await page.locator('[data-filter-session]').selectOption('2024W');assert.match(await page.locator('[data-passport-standing]').textContent(),/≈/);await page.locator('[data-passport-number]').fill('85');await page.locator('[data-passport-number]').press('Tab');
 await check('classes','/my-classes');const controls=await page.locator('#lineupSelect,#newLineup,.lineup-more>summary').evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return {y:r.y,h:r.height}}));assert.ok(controls.every(c=>Math.abs(c.y-controls[0].y)<1&&Math.abs(c.h-controls[0].h)<1),'Semester controls must align: '+JSON.stringify(controls));await visual('semester-controls');await page.fill('#manualCode','CPSC 110');await page.locator('#addButton').click();await page.locator('.lineup-course').waitFor();await page.locator('[data-inline-grade]').fill('85');await page.locator('[data-inline-grade]').press('Tab');await page.locator('[data-workspace-view=goals]').click();await page.locator('#gradePlanner').waitFor();assert.ok(!(await page.locator('.workspace-primary').isVisible()));await visual('goals');await page.screenshot({path:'preview-screenshots/'+name+'-goals.png',fullPage:true});await page.locator('[data-workspace-view=standing]').click();await page.locator('#completedStanding').waitFor();await visual('standing');await page.screenshot({path:'preview-screenshots/'+name+'-standing.png',fullPage:true});await page.locator('.view-tabs [data-workspace-view=classes]').click();await page.locator('.lineup-course').waitFor();assert.equal(await page.locator('#semesterGlance #plannerTarget').count(),1);await page.fill('#plannerTarget','85');await page.locator('#plannerTarget').press('Tab');assert.equal(await page.inputValue('#plannerTarget'),'85');await page.locator('#importToggle').click();await page.fill('#scheduleInput','MATH_V 100 - 101');await page.locator('#importButton').click();await page.waitForFunction(()=>document.querySelectorAll('.lineup-course').length===2);assert.equal(await page.inputValue('#scheduleInput'),'');await page.locator('#importToggle').click();assert.equal(await page.locator('.lineup-row').count(),2);await page.locator('.course-row-menu summary').first().click();await page.locator('.course-row-menu[open] [data-swap-start]').first().waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('.course-row-menu[open]').count(),0);assert.ok(await page.locator('.lineup-row .course-title-block small').evaluateAll(els=>els.every(e=>e.scrollWidth<=e.clientWidth+1&&getComputedStyle(e).whiteSpace==='normal')),'Course titles must wrap without clipping');await page.evaluate(()=>{document.activeElement?.blur();window.scrollTo({top:0,behavior:'instant'})});await visual('classes-dark');await page.selectOption('#appearance','light');await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await visual('classes-light');await page.selectOption('#appearance','system');await page.screenshot({path:'preview-screenshots/'+name+'-classes-populated.png',fullPage:true});
 await check('gpa','/gpa');await page.fill('#quickGpa','85');assert.match(await page.locator('#quickGpaResult').textContent(),/3\.95/);await visual('gpa-dark');await page.selectOption('#appearance','light');await visual('gpa-light');await page.selectOption('#appearance','system');await page.fill('#quickGpa','49');assert.match(await page.locator('#quickGpaResult').textContent(),/not specified/);
 await check('data','/data');await page.locator('#coverageMetrics strong').first().waitFor();assert.match(await page.locator('#coverageMetrics').textContent(),/21,280/);await visual('data-dark');await page.selectOption('#appearance','light');await visual('data-light');await page.selectOption('#appearance','system');
 assert.deepEqual(errors,[],name+' browser uncaught errors');await context.close();console.log(name+' browser smoke tests passed');
}
const matrix=[['phone-narrow',320,568],['phone-small',360,800],['phone-375',375,812],['phone',390,844],['phone-393',393,852],['phone-android',412,915],['phone-large',430,932],['tablet',768,1024],['reference',887,887],['small-desktop',901,768],['laptop-small',1280,720],['laptop',1366,768],['laptop-large',1440,900],['desktop-wide',1920,1080],['breakpoint',701,900]];
for(const [label,width,height] of matrix){
 const context=await browser.newContext({viewport:{width,height},colorScheme:'dark',hasTouch:width<701});const p=await context.newPage();
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 for(const [route,selector,name] of [['/','.home-center','home'],['/course?campus=UBCV&subject=CPSC&course=110&view=instructors','.instructor-panel','instructors'],['/course?campus=UBCV&subject=CPSC&course=110','.distribution-panel','grades'],['/course?campus=UBCV&subject=CPSC&course=110&view=history','#historical-trends','history'],['/my-classes','.workspace-primary','classes'],['/my-classes?view=goals','#emptyGoals','goals'],['/my-classes?view=standing','#completedStanding','standing'],['/explore','.catalog-card','browse'],['/gpa','#quickGpaResult','gpa'],['/data','#coverageMetrics strong','data']]){
  await p.goto(base+route);await p.locator(selector).first().waitFor();await p.evaluate(()=>document.fonts.ready);
  for(const theme of ['dark','light']){
   await p.selectOption('#appearance',theme);
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),label+' '+name+' '+theme+' horizontal page overflow');
   if(name==='home'&&width>=360)assert.ok(await p.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+2),label+' '+theme+' homepage overflow');
   if(name==='instructors')assert.ok(await p.locator('.roster-table').evaluate(t=>[...t.querySelectorAll('td,th')].every(cell=>cell.scrollWidth<=cell.clientWidth+2)),label+' truncated roster cell');
   if(name==='grades'){
    assert.ok(await p.locator('#reportForm').evaluate(form=>form.getBoundingClientRect().bottom<=document.querySelector('.site-header').getBoundingClientRect().bottom+1),label+' course search outside header');
    if(width>=1280)assert.ok(await p.locator('#course-distribution').evaluate(panel=>panel.getBoundingClientRect().bottom<=innerHeight),label+' chart cut off');
    if(width>=1280)assert.ok(await p.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),label+' default Grades should fit without scrolling');
    if(width>=360 && width<=430)assert.ok(await p.locator('#course-distribution .grade-distribution-svg').evaluate(svg=>svg.getBoundingClientRect().bottom<=innerHeight),label+' mobile grade bands cut off');
   }
   if(name==='grades'&&width<=700)assert.ok(await p.locator('.grade-svg-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+2),label+' incomplete mobile histogram');
   await p.screenshot({path:'preview-screenshots/matrix-'+label+'-'+name+'-'+theme+'.png',fullPage:false});
  }
 }
 assert.deepEqual(errors,[],label+' browser exceptions');await context.close();console.log('Responsive matrix passed: '+label+' '+width+'x'+height);
}
}finally{await browser.close();await new Promise(r=>server.close(r))}
