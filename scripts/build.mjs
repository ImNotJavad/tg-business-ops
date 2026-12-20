// scripts/build.mjs: Code-splitting ESM + CSS bundler producing immutable hashed assets under dist/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const srcWebDir = path.join(rootDir, 'src', 'web');
const distDir = path.join(rootDir, 'dist');
const assetsDir = path.join(distDir, 'assets');

function minifyHtml(raw) {
  return raw
    // Preserve our placeholders if any remain; strip regular HTML comments
    .replace(/<!--(?!\s*APP_(?:CSS|JS)\s*-->)[\s\S]*?-->/g, '')
    // Collapse whitespace between tags
    .replace(/>\s+</g, '><')
    // Collapse consecutive spaces/newlines inside lines (safe for normal HTML text)
    .replace(/\r?\n\s+/g, ' ')
    .trim();
}

export async function buildFrontend({ quiet = false } = {}) {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // 1. Code-split ESM JS bundle with content hashes & full identifier mangling
  const jsRes = await build({
    entryPoints: [path.join(srcWebDir, 'main.js')],
    outdir: distDir,
    entryNames: 'assets/[name]-[hash]',
    chunkNames: 'assets/[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    target: ['es2020'],
    minify: true,
    metafile: true,
  });

  // 2. Bundled & minified CSS with content hash
  const cssRes = await build({
    entryPoints: [path.join(srcWebDir, 'styles', 'main.css')],
    outdir: distDir,
    entryNames: 'assets/style-[hash]',
    bundle: true,
    minify: true,
    metafile: true,
  });

  const jsOutputs = Object.entries(jsRes.metafile.outputs);
  const cssOutputs = Object.entries(cssRes.metafile.outputs);

  const mainEntry = jsOutputs.find(([, info]) => info.entryPoint && info.entryPoint.endsWith('main.js'));
  const cssEntry = cssOutputs.find(([, info]) => info.entryPoint && info.entryPoint.endsWith('main.css'));

  if (!mainEntry || !cssEntry) {
    throw new Error('Failed to resolve main JS or CSS entry outputs from esbuild metafile');
  }

  const mainJsRel = '/' + path.relative(distDir, path.resolve(rootDir, mainEntry[0])).replace(/\\/g, '/');
  const mainCssRel = '/' + path.relative(distDir, path.resolve(rootDir, cssEntry[0])).replace(/\\/g, '/');

  // 3. Inject hashed tags into minified dist/index.html
  const htmlTemplate = fs.readFileSync(path.join(srcWebDir, 'index.html'), 'utf8');
  const htmlOut = minifyHtml(htmlTemplate)
    .replace('<!-- APP_CSS -->', `<link rel="stylesheet" href="${mainCssRel}">`)
    .replace('<!-- APP_JS -->', `<script type="module" src="${mainJsRel}"></script>`);

  const indexOutPath = path.join(distDir, 'index.html');
  fs.writeFileSync(indexOutPath, htmlOut, 'utf8');

  const summary = {
    mainJs: mainJsRel,
    mainCss: mainCssRel,
    indexBytes: Buffer.byteLength(htmlOut),
    chunks: [
      ...jsOutputs.map(([p, info]) => ({ file: path.relative(distDir, path.resolve(rootDir, p)).replace(/\\/g, '/'), bytes: info.bytes })),
      ...cssOutputs.map(([p, info]) => ({ file: path.relative(distDir, path.resolve(rootDir, p)).replace(/\\/g, '/'), bytes: info.bytes })),
    ],
  };

  if (!quiet) {
    const totalJs = jsOutputs.reduce((s, [, i]) => s + i.bytes, 0);
    const totalCss = cssOutputs.reduce((s, [, i]) => s + i.bytes, 0);
    const initialBootBytes = summary.indexBytes + mainEntry[1].bytes + cssEntry[1].bytes;
    console.log(`[build] dist/index.html: ${(summary.indexBytes / 1024).toFixed(1)} KB`);
    console.log(`[build] Entry JS (${mainJsRel}): ${(mainEntry[1].bytes / 1024).toFixed(1)} KB | All JS chunks (${jsOutputs.length}): ${(totalJs / 1024).toFixed(1)} KB`);
    console.log(`[build] CSS (${mainCssRel}): ${(totalCss / 1024).toFixed(1)} KB`);
    console.log(`[build] Initial boot payload (HTML + entry JS + CSS): ${(initialBootBytes / 1024).toFixed(1)} KB`);
    for (const c of summary.chunks) {
      console.log(`  - ${c.file}: ${(c.bytes / 1024).toFixed(1)} KB`);
    }
  }
  return summary;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  await buildFrontend();
}
