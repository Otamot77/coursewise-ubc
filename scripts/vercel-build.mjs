// Vercel build hook. Generated archives stay out of Git and public static assets.
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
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
for (const file of ['index.html', 'assets/app.mjs', 'assets/styles.css', 'assets/redesign.css', 'assets/indigo.css', 'assets/structural.css', 'assets/theme-init.js', 'assets/analytics.mjs', 'assets/fonts/geist-latin-wght-normal.woff2', 'lib/instructors.mjs']) {
  if (!existsSync(path.join(root, file))) throw new Error('Missing required frontend file: ' + file);
}
