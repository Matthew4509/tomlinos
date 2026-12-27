// Builds the desktop into out/: strips the TypeScript types with Node's own tool (no bundler, no outside code),
// rewrites the ".ts" import endings to ".js", copies public/, and writes storage.json saying "browser" (a static copy
// keeps its files in the browser; the dev server and the live server answer /storage.json themselves).
// Run from the repository folder:  npm run build
// Elsewhere (two builds side by side):  node tools/build.mjs --out <folder>. The folder is emptied first, so it must be
// missing, empty, or an earlier build (it holds app/, index.html, storage.json and version.json); anything else is refused.
import { stripTypeScriptTypes } from 'node:module';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { checkFolder } from './check-owner-quotes.mjs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cspValue, outsideSources, why } from './headers.mjs';
import { buildHelpIndex } from './help-index.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = outFolder(process.argv.slice(2));

/** out/, or the folder after --out, checked so that emptying it cannot take anything but an earlier build. */
function outFolder(args) {
  const at = args.indexOf('--out');
  if (at < 0) return join(root, 'out');
  const given = args[at + 1];
  if (!given || given.startsWith('--')) refuse('--out needs a folder: node tools/build.mjs --out <folder>');
  const folder = resolve(given);
  const inside = (parent, child) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
  // Never the project itself, a folder that holds it, or one of its source folders.
  if (inside(folder, root)) refuse(`${folder} holds the project; build into a folder of its own.`);
  for (const keep of ['src', 'public', 'server', 'test', 'tools', '.git']) if (inside(join(root, keep), folder)) refuse(`${folder} is inside ${keep}/; build into a folder of its own.`);
  if (!existsSync(folder)) return folder;
  if (!statSync(folder).isDirectory()) refuse(`${folder} is a file, not a folder.`);
  const names = readdirSync(folder);
  const earlierBuild = ['app', 'index.html', 'storage.json', 'version.json'].every(name => names.includes(name));
  if (names.length && !earlierBuild) refuse(`${folder} is not empty and is not an earlier build, so it is left alone. Pick an empty or new folder.`);
  return folder;
}

function refuse(message) {
  console.error(`Build stopped: ${message}`);
  process.exit(2);
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** "./x.ts" -> "./x.js" in import/export-from/dynamic import. Only relative specifiers are touched. */
function rewriteImports(code) {
  return code
    .replace(/(\bfrom\s*)(['"])(\.{1,2}\/[^'"]+)\.ts\2/g, '$1$2$3.js$2')
    .replace(/(\bimport\s*)(['"])(\.{1,2}\/[^'"]+)\.ts\2/g, '$1$2$3.js$2')
    .replace(/(\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\.ts\2/g, '$1$2$3.js$2');
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'app'), { recursive: true });

let count = 0;
for (const file of walk(join(root, 'src'))) {
  if (!file.endsWith('.ts')) continue;
  const rel = relative(join(root, 'src'), file).replace(/\.ts$/, '.js');
  const target = join(out, 'app', rel);
  mkdirSync(dirname(target), { recursive: true });
  // Strip mode refuses enums and namespaces itself (as erasableSyntaxOnly does in the type check).
  const code = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' });
  writeFileSync(target, rewriteImports(code));
  count++;
}

cpSync(join(root, 'public'), out, { recursive: true });
// The page's security policy comes from security-headers.json (the one list), never typed into index.html by hand.
const indexPath = join(out, 'index.html');
const page = readFileSync(indexPath, 'utf8');
if (!page.includes('content="__CSP__"')) throw new Error('public/index.html lost its __CSP__ placeholder.');
for (const src of outsideSources()) if (!why[src]) throw new Error(`security-headers.json: ${src} has no reason in "why".`);
writeFileSync(indexPath, page.replace('content="__CSP__"', `content="${cspValue({ meta: true })}"`));
writeFileSync(join(out, 'storage.json'), JSON.stringify({ backend: 'browser' }) + '\n');
// The version About shows (and an update check can compare against), from package.json.
writeFileSync(join(out, 'version.json'), JSON.stringify({ version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version }) + '\n');
// Assistant's Help answers from the apps' own words: their menus, buttons, Keys lists, dialogs, CAD Draft's help and
// the README, read from the source now (tools/help-index.mjs), so each build's help names that build's places.
const help = buildHelpIndex(root);
writeFileSync(join(out, 'app', 'help-index.json'), JSON.stringify(help));
// Comments ship as written, so none may quote or cite the person who asked for the code (tools/check-owner-quotes.mjs).
const quotes = [...checkFolder(out, { release: true }), ...checkFolder(join(root, 'server')).map(q => ({ ...q, file: `server/${q.file}` }))];
if (quotes.length) {
  for (const q of quotes) console.error(`${q.file}:${q.line}  ${q.what}\n    ${q.text}`);
  console.error(`\nBuild stopped: ${quotes.length} comment(s) quote or cite the owner. Rewrite each as the reason for the code.`);
  process.exit(1);
}
console.log(`Built ${count} files into ${relative(process.cwd(), out) || 'out'} (help index: ${help.passages.length} passages)`);
