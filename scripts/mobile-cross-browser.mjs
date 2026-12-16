import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {webkit,firefox} from 'playwright';
process.env.NODE_ENV='test';
const {server}=await import('../server.mjs');
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
await mkdir('preview-screenshots',{recursive:true});
try{
 for(const [engine,launcher] of [['webkit',webkit],['firefox',firefox]]){
  const browser=await launcher.launch({headless:true});
  try{
   for(const [label,width,height] of [['phone',390,844],['narrow',320,568],['laptop',1366,768]]){
    const context=await browser.newContext({viewport:{width,height},colorScheme:'dark',hasTouch:engine==='webkit'&&width<700});
    const page=await context.newPage(),errors=[];page.on('pageerror',err=>errors.push(err.message));
    const tap=async locator=>{if(engine==='webkit'&&width<700)await locator.tap();else await locator.click()};
    try{
     await page.goto(base+'/explore');await page.locator('.catalog-card').first().waitFor();
     const filter=page.locator('.filter-menu'),panel=filter.locator('.filter-content');
     await tap(filter.locator('summary'));await panel.waitFor();
     await tap(page.locator('#browseMin85'));await page.selectOption('#browseMin85','20');
     // Native selectors can transiently lose focus. This must never close the filter panel.
     await page.locator('#browseMin85').blur();assert.ok(await panel.isVisible());
     await page.locator('#browseMaxRange').focus();await page.selectOption('#browseMaxRange','15');
     await page.locator('#browseRecentComplete').check();
     await page.waitForFunction(()=>document.querySelector('#catalogStatus').textContent.includes('matching course'));
     assert.ok(await panel.isVisible());assert.equal(await page.locator('#filterCount').textContent(),'3');
     assert.equal(await page.inputValue('#browseMin85'),'20');assert.equal(await page.inputValue('#browseMaxRange'),'15');
     assert.ok(await panel.evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1}),engine+' '+label+' filter viewport');
     await page.screenshot({path:'preview-screenshots/'+engine+'-'+label+'-filters.png'});
     await page.locator('[data-filter-done]').focus();await page.keyboard.press('Escape');assert.ok(!(await panel.isVisible()));
     await tap(filter.locator('summary'));assert.equal(await page.inputValue('#browseMin85'),'20');
     await tap(page.locator('[data-filter-clear]'));assert.ok(await panel.isVisible());assert.equal(await page.locator('#filterCount').textContent(),'');
     await tap(page.locator('[data-filter-done]'));assert.ok(!(await panel.isVisible()));
     for(const [route,selector,name] of [['/','.home-center','home'],['/course?campus=UBCV&subject=CPSC&course=110&view=instructors','.instructor-panel','instructors'],['/course?campus=UBCV&subject=CPSC&course=110','.distribution-panel','grades'],['/course?campus=UBCV&subject=CPSC&course=110&view=history','#historical-trends','history'],['/my-classes','.workspace-primary','classes'],['/gpa','#quickGpaResult','gpa'],['/data','#coverageMetrics strong','data']]){
      await page.goto(base+route);await page.locator(selector).first().waitFor();await page.evaluate(()=>document.fonts.ready);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),engine+' '+label+' '+name+' overflow');
      await page.screenshot({path:'preview-screenshots/'+engine+'-'+label+'-'+name+'.png'});
     }
     assert.deepEqual(errors,[],engine+' '+label+' browser errors');
     console.log('CW_CROSS_BROWSER '+engine+' '+label+' PASS');
    }finally{await context.close()}
   }
  }finally{await browser.close()}
 }
}finally{await new Promise(r=>server.close(r))}
