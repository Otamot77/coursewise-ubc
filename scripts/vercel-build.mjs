// Vercel build hook. Generated archives stay out of Git and public static assets.
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { SHARDS, shardFor, makeCatalog, CATALOG_VERSION } from '../data-index.mjs';
import { buildClient } from './build-client.mjs';
import { INITIAL_ROUTES, renderInitialPage } from '../page-shell.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = ['course-index.json.gz', 'metadata.json', 'coverage.json'];
const dataReady = () => files.every(name => {
  const file = path.join(root, 'data', name);
  return existsSync(file) && statSync(file).size > 0;
});
const publicArchive = 'https://codeload.github.com/DonneyF/ubc-pair-grade-data/zip/18af317b9ded65047f8438b854317b4ff7fcb88d';
const archiveUrl = process.env.COURSEWISE_PAIR_ARCHIVE_URL ||
  (process.env.COURSEWISE_IMPORT_PUBLIC_PAIR === '1' ? publicArchive : '');
if (dataReady()) {
  console.log('Using existing generated grade index.');
} else if (archiveUrl) {
  if (new URL(archiveUrl).protocol !== 'https:') throw new Error('PAIR archive URL must use HTTPS.');
  const temp = await mkdtemp(path.join(tmpdir(), 'coursewise-pair-'));
  try {
    const zip = path.join(temp, 'pair.zip');
    const response = await fetch(archiveUrl, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok || !response.body) throw new Error('PAIR archive download failed: HTTP ' + response.status);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(zip));
    const result = spawnSync('python3', ['scripts/import_pair_data.py', zip], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0 || !dataReady()) throw new Error('PAIR archive import failed.');
    console.log('Generated complete grade index for server deployment.');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
} else {
  console.warn('No authorized PAIR archive configured. Coursewise will run in API-only mode; catalog and instructor distribution coverage are limited.');
  if (process.env.COURSEWISE_REQUIRE_DATA === '1') throw new Error('Required PAIR archive is missing.');
}
for (const file of ['index.html', 'assets/app.mjs', 'assets/styles.css', 'assets/redesign.css', 'assets/indigo.css', 'assets/structural.css','assets/course.css', 'assets/theme-init.js', 'assets/analytics.mjs', 'assets/fonts/geist-latin-wght-normal.woff2', 'lib/instructors.mjs']) {
  if (!existsSync(path.join(root, file))) throw new Error('Missing required frontend file: ' + file);
}

/* Explicit client-only allowlist. The raw grade index, server, tests and analytics
   validation code are never copied into public. */
const publicFiles = [
 'assets/app.mjs','assets/analytics.mjs','assets/theme-init.js','assets/styles.css','assets/redesign.css','assets/indigo.css','assets/structural.css','assets/course.css','assets/favicon.svg','assets/fonts/geist-latin-wght-normal.woff2',
 'lib/schedule.mjs','lib/workday-xlsx.mjs','lib/grades.mjs','lib/planner.mjs','lib/instructors.mjs','lib/comparison.mjs','lib/passport.mjs','lib/lineups.mjs','lib/charts.mjs','lib/completed.mjs'
];
// Include only transitive client imports from the approved modules.
const copied=new Set(publicFiles);
for(const file of publicFiles){
 if(!file.endsWith('.mjs'))continue;
 const source=await readFile(path.join(root,file),'utf8');
 for(const match of source.matchAll(/(?:from\s*|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g)){
  if(!match[1].startsWith('.'))continue;
  const dep=path.posix.normalize(path.posix.join(path.posix.dirname(file),match[1]));
  if(!dep.startsWith('lib/')&&!dep.startsWith('assets/'))throw Error('Unexpected client dependency '+dep);
  if(!copied.has(dep)){copied.add(dep);publicFiles.push(dep);}
 }
}
for(const file of publicFiles){
 const dest=path.join(root,'public',file);
 await mkdir(path.dirname(dest),{recursive:true});
 await copyFile(path.join(root,file),dest);
}
const shell=await buildClient(root,await readFile(path.join(root,'index.html'),'utf8'));
for(const route of Object.keys(INITIAL_ROUTES)){
 const name=route==='/'?'index.html':route.slice(1)+'.html';
 await writeFile(path.join(root,'public',name),renderInitialPage(shell,route));
}
console.log('Prepared '+publicFiles.length+' static client assets and '+Object.keys(INITIAL_ROUTES).length+' static page shells for CDN delivery.');

/* Generate a small searchable catalog and private course shards. The original
   imported archive remains the canonical build input, not a runtime dependency. */
if(dataReady()){
 const dir=path.join(root,'data'),archive=await readFile(path.join(dir,'course-index.json.gz'));
 const digest=createHash('sha256').update(archive).digest('hex'),manifestFile=path.join(dir,'shard-manifest.json');
 let current;try{current=JSON.parse(await readFile(manifestFile,'utf8'))}catch{}
 if(current?.digest!==digest||current?.version!==1||current?.catalogVersion!==CATALOG_VERSION||current?.shards!==SHARDS||!existsSync(path.join(dir,'catalog.json.gz'))||!existsSync(path.join(dir,'instructors.json.gz'))||!Array.from({length:SHARDS},(_,i)=>existsSync(path.join(dir,'shards',i+'.json.gz'))).every(Boolean)){
  const data=JSON.parse(gunzipSync(archive)),groups=Array.from({length:SHARDS},()=>Object.create(null));
  const keys=Object.keys(data);
  for(const key of keys)groups[shardFor(key)][key]=data[key];
  await mkdir(path.join(dir,'shards'),{recursive:true});
  const packed=value=>gzipSync(JSON.stringify(value),{level:6});
  const {instructors, ...listing}=makeCatalog(data);
  await writeFile(path.join(dir,'catalog.json.gz'),packed(listing));
  await writeFile(path.join(dir,'instructors.json.gz'),packed(instructors));
  for(let i=0;i<SHARDS;i++)await writeFile(path.join(dir,'shards',i+'.json.gz'),packed(groups[i]));
  await writeFile(manifestFile,JSON.stringify({version:1,catalogVersion:CATALOG_VERSION,shards:SHARDS,count:keys.length,digest}));
  console.log('Generated '+SHARDS+' private course shards and precomputed catalog for '+keys.length+' profiles.');
 }else console.log('Reusing verified course shard build.');
}

// Optional academic metadata is isolated from the historical grade build.
if (process.env.COURSEWISE_IMPORT_CALENDAR === '1' ||
    (process.env.VERCEL === '1' && process.env.COURSEWISE_IMPORT_CALENDAR !== '0')) {
 const result = spawnSync('python3', ['scripts/import_calendar.py'], {cwd:root, stdio:'inherit', timeout:240000});
 if (result.status !== 0) console.warn('Calendar refresh incomplete. Grade reports remain available.',result.error?.message);
}
