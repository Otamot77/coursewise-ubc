import { build } from 'esbuild';
import { readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

// Stable source URLs still work for local development. Only content-addressed
// files can use a long cache lifetime across production navigations.
export async function buildClient(root, html) {
  const out = path.join(root,'public','static');
  await rm(out,{recursive:true,force:true});
  await mkdir(out,{recursive:true});
  async function emit(name, data) {
    const digest = createHash('sha256').update(data).digest('hex').slice(0,16);
    const file = name.replace('.', '-'+digest+'.');
    await writeFile(path.join(out,file),data);
    return '/static/'+file;
  }
  const read = file => readFile(path.join(root,file));
  const styles = [...html.matchAll(/<link href="(\/assets\/[\w-]+\.css)" rel="stylesheet"\/>/g)];
  if (!styles.length) throw Error('No stylesheets found');
  const [app, cssFiles, theme, font, icon] = await Promise.all([
    build({absWorkingDir:root,entryPoints:['assets/app.mjs'],bundle:true,
      write:false,format:'esm',target:'es2022',minify:true,metafile:true}),
    Promise.all(styles.map(match => read(match[1]))),
    read('assets/theme-init.js'), read('assets/fonts/geist-latin-wght-normal.woff2'),read('assets/favicon.svg')
  ]);
  for (const input of Object.keys(app.metafile.inputs)) {
    if (!/^(assets|lib)\/[\w-]+\.mjs$/.test(input)) throw Error('Unexpected browser dependency '+input);
  }
  const fontUrl = await emit('geist.woff2',font);
  const css = cssFiles.join('\n').replaceAll('/assets/fonts/geist-latin-wght-normal.woff2',fontUrl);
  const cssUrl = await emit('coursewise.css',css);
  const script = await emit('coursewise.js',app.outputFiles[0].contents);
  const themeUrl = await emit('theme.js',theme);
  const iconUrl = await emit('favicon.svg',icon);
  for (const [tag] of styles) html = html.replace(tag,'');
  return html.replace('/assets/favicon.svg',iconUrl)
    .replace('<script src="/assets/theme-init.js"></script>',
      `<link rel="preload" href="${fontUrl}" as="font" type="font/woff2" crossorigin>
<link rel="modulepreload" href="${script}">
<script src="${themeUrl}"></script><link href="${cssUrl}" rel="stylesheet"/>`)
    .replace('/assets/app.mjs',script);
}
