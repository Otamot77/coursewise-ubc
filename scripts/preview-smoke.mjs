import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
process.env.NODE_ENV='test';
const {server}=await import('../server.mjs');
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const health=await (await fetch(base+'/api/health')).json();
assert.ok(health.indexedCourses>20000,'Full real grade archive is required');
await mkdir('preview-screenshots',{recursive:true});
const browser=await chromium.launch({headless:true});
try{
for(const [name,viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]){
 const context=await browser.newContext({viewport,colorScheme:'dark'});const page=await context.newPage();const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const check=async(label,route)=>{await page.goto(base+route);await page.locator('[data-page].is-active').waitFor();assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>document.fonts.check('14px Geist')));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),name+' '+label+' overflows viewport');await page.screenshot({path:'preview-screenshots/'+name+'-'+label+'-dark.png',fullPage:true});await page.selectOption('#appearance','light');assert.equal(await page.locator('html').getAttribute('data-theme'),'light');await page.screenshot({path:'preview-screenshots/'+name+'-'+label+'-light.png',fullPage:true});await page.selectOption('#appearance','system');assert.equal(await page.locator('html').getAttribute('data-theme'),'dark')};
 await check('home','/');
 await page.fill('#homeCode','CPSC 110');await page.locator('#homeMessage .course-suggestion').first().waitFor();await page.locator('#homeCode').press('ArrowDown');assert.ok(await page.evaluate(()=>document.activeElement.classList.contains('course-suggestion')));await page.keyboard.press('Enter');await page.waitForURL('**/course?**');await page.locator('.course-overview').waitFor();await page.locator('.instructor-roster-table').waitFor();assert.ok(await page.locator('.gpa-equivalent').count());await page.screenshot({path:'preview-screenshots/'+name+'-course-dark.png',fullPage:true});
 const picks=page.locator('[data-instructor-pick]');if(await picks.count()>=2){await picks.nth(0).check();await picks.nth(1).check();await page.locator('.instructor-compare-grid').waitFor();assert.equal(await page.locator('.instructor-compare-card').count(),2)}
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),name+' course overflows viewport');
 await page.selectOption('#appearance','light');await page.screenshot({path:'preview-screenshots/'+name+'-course-light.png',fullPage:true});await page.selectOption('#appearance','system');
 await page.goto(base+'/');await page.locator('#recentCourseLinks .course-suggestion').first().waitFor();
 await check('browse','/explore');await page.locator('.catalog-card').first().waitFor();await page.fill('#browseSearch','CPEN 221');await page.waitForFunction(()=>document.querySelector('.catalog-card')?.textContent.includes('CPEN 221'));await page.locator('.catalog-card').first().click();await page.waitForURL('**/course?**');await page.goto(base+'/explore');assert.equal(await page.inputValue('#browseSearch'),'CPEN 221');
 await check('classes','/my-classes');await page.fill('#manualCode','CPSC 110');await page.locator('#addButton').click();await page.locator('.lineup-course').waitFor();await page.locator('[data-inline-grade]').fill('85');await page.locator('[data-inline-grade]').press('Tab');await page.locator('.grade-planner').waitFor();await page.screenshot({path:'preview-screenshots/'+name+'-classes-populated.png',fullPage:true});
 await check('gpa','/gpa');await page.fill('#quickGpa','85');assert.match(await page.locator('#quickGpaResult').textContent(),/3\.95/);await page.fill('#quickGpa','49');assert.match(await page.locator('#quickGpaResult').textContent(),/not specified/);
 await check('data','/data');await page.locator('#coverageMetrics strong').first().waitFor();assert.match(await page.locator('#coverageMetrics').textContent(),/21,280/);
 assert.deepEqual(errors,[],name+' browser uncaught errors');await context.close();console.log(name+' browser smoke tests passed');
}
}finally{await browser.close();await new Promise(r=>server.close(r))}
