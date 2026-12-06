import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {writeFile,rm} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const baseline=path.join(root,'.cw-benchmark-baseline.mjs');
const sha='79ff3bcb2a9bece2bda881db0cfe52b40e355066';
const paths=['/','/assets/app.mjs','/api/course?campus=UBCV&subject=CPSC&course=110','/api/course-search?campus=UBCV&q=CPSC11&mode=autocomplete','/api/catalog?campus=UBCV'];
if(process.argv[2]==='--worker'){
 process.env.NODE_ENV='test';
 const start=performance.now(),{server}=await import(pathToFileURL(process.argv[3]).href);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const startupMs=performance.now()-start,base='http://127.0.0.1:'+server.address().port,results={};
 try{
  for(const route of paths){
   const times=[];
   for(let i=0;i<7;i++){const begin=performance.now(),r=await fetch(base+route);await r.arrayBuffer();assert.ok(r.ok);times.push(performance.now()-begin)}
   const warm=times.slice(1).sort((a,b)=>a-b);results[route]={firstMs:times[0],warmMedianMs:(warm[2]+warm[3])/2};
  }
  console.log('CW_SAMPLE '+JSON.stringify({startupMs,results}));
 }finally{await new Promise(r=>server.close(r))}
}else{
 await writeFile(baseline,execFileSync('git',['show',sha+':server.mjs'],{cwd:root}));
 try{
  const groups={baseline:[],optimized:[]};
  for(let i=0;i<3;i++)for(const [label,file] of [['baseline',baseline],['optimized',path.join(root,'server.mjs')]]){
   const run=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--worker',file],{cwd:root,encoding:'utf8',timeout:120000});
   if(run.status!==0)throw Error(run.stdout+' '+run.stderr);
   const line=run.stdout.split('\n').find(x=>x.startsWith('CW_SAMPLE '));assert.ok(line);groups[label].push(JSON.parse(line.slice(10)));
  }
  const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const summary={method:'Three fresh Node processes per version, same complete archive, same CI runner, localhost; frontend asset bytes are current in both versions. Not Vercel platform cold starts.',baselineSha:sha};
  for(const [name,samples] of Object.entries(groups)){summary[name]={startupMs:median(samples.map(x=>x.startupMs)),routes:Object.fromEntries(paths.map(route=>[route,{firstMs:median(samples.map(x=>x.results[route].firstMs)),warmMedianMs:median(samples.map(x=>x.results[route].warmMedianMs))}]))};}
  await writeFile(path.join(root,'preview-screenshots','backend-benchmark.json'),JSON.stringify(summary,null,2));
  console.log('CW_BENCHMARK '+JSON.stringify(summary));
 }finally{await rm(baseline,{force:true})}
}
