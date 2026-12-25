// Builds the upload for a cPanel host: dist/tomlinos-<version>.zip. Unzip it in the account's HOME folder (the one that
// holds public_html) and it lands as:
//   public_html/            the desktop's page, .htaccess, storage.json (says "server"), and two tiny api/*.php doors
//   tomlinos/                 the real PHP (api/, lib/), config.example.php, tools/, and data/ (files + accounts)
// Nothing in tomlinos/ can be fetched from the web: it sits beside public_html, not inside it.
// Left out on purpose: authenticator.* (the 2FA test page), server/dev-router.php, server/config.php (the local one).
// Run from the repository folder:  npm run package
// It packs only what a commit holds: a tree with changes or new files stops it (buildCommit). For a local look at a
// half-done tree:  npm run package -- --allow-dirty  (the zip is stamped "dirty", and tools/release.mjs never signs it).
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { headerList } from './headers.mjs';
import { writeZip } from './zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** A text file from tools/templates with its {{name}} places filled in. Lines end in LF whatever the checkout did. */
export function fromTemplate(name, values) {
  const text = readFileSync(join(root, 'tools', 'templates', name), 'utf8').replace(/\r\n/g, '\n');
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`tools/templates/${name} has {{${key}}}, which the packager does not fill.`);
    return values[key];
  });
}

const dist = join(root, 'dist');
const stage = join(dist, 'stage');
const web = join(stage, 'public_html');
const priv = join(stage, 'tomlinos');
const zip = join(dist, `tomlinos-${version}.zip`);

/** The apps src/release.ts hides. A list this cannot find or read stops the packing: guessing "none" would ship them. */
export function readHiddenApps(source) {
  const found = /HIDDEN_APPS[^=]*=\s*(\[[^\]]*\])/.exec(source)?.[1];
  let list;
  try {
    list = found === undefined ? null : JSON.parse(found.replaceAll("'", '"'));
  } catch {
    list = null;
  }
  if (!Array.isArray(list) || !list.every((id) => typeof id === 'string')) {
    throw new Error("The HIDDEN_APPS list in src/release.ts could not be read (write it as ['id', 'id'] on one line), so the hidden apps cannot be left out. Nothing was packed.");
  }
  return list;
}

/** Hidden apps whose own page has another name. */
const STAND_ALONE = { printer: 'office-printer' };
/**
 * Hidden apps whose code still ships: the shell loads the Office Printer's print messages at start
 * (app/apps/printer/entry.js, imported by shell.js and keys.js), and the app itself stays public.
 */
const KEEP_CODE = new Set(['printer']);

/** What stays out of public_html for the hidden apps: paths from the web root, a folder ends in a slash. */
export function leftOutPaths(hidden) {
  return hidden.flatMap((id) => [
    ...(STAND_ALONE[id] ? [`${STAND_ALONE[id]}/`] : []),
    ...(KEEP_CODE.has(id) ? [] : [`app/apps/${id}.js`, `app/apps/${id}/`]),
  ]);
}

/** Whether a file of the web root (a path with forward slashes) is left out. */
export function isLeftOut(path, leftOut) {
  return leftOut.some((p) => (p.endsWith('/') ? path === p.slice(0, -1) || path.startsWith(p) : path === p));
}

/**
 * Files that ship and load a left-out file as soon as they load (an import at the top), each as "file -> left-out
 * file". Such a file would break the desktop. One loaded later with import(), when its app is opened, is fine: a
 * hidden app is never opened.
 */
export function staticImportsOfLeftOut(files, leftOut) {
  const found = [];
  const imports = /(?:^|[;\n])[ \t]*(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]|(?:^|[;\n])[ \t]*import\s*['"]([^'"]+)['"]/g;
  for (const { path, text } of files) {
    for (const m of text.matchAll(imports)) {
      const spec = m[1] ?? m[2];
      if (!spec.startsWith('.')) continue;
      const target = posix.normalize(posix.join(posix.dirname(path), spec));
      if (isLeftOut(target, leftOut)) found.push(`${path} -> ${target}`);
    }
  }
  return found;
}

/** The folders and files the zip is made from (tools/build.mjs reads src/ and public/; the rest are copied whole). */
const SHIPPED = ['src', 'public', 'server/api', 'server/lib', 'server/tools', 'server/vendor', 'server/books', 'server/config.example.php', 'package.json', 'security-headers.json', 'LICENSE', 'README.md'];

/**
 * The commit the zip is stamped with: HEAD, when the tree holds nothing a commit does not (no changes, no new files
 * anywhere, and no ignored files in a folder that ships, which the copy would take along). Anything else stops the
 * packing, naming the files; with allowDirty it packs anyway and stamps "dirty", which tools/release.mjs never signs.
 */
export function buildCommit(dir, allowDirty) {
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  const changed = git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean);
  const ignored = git('status', '--porcelain', '--ignored', '--untracked-files=all', '--', ...SHIPPED).split('\n').filter(l => l.startsWith('!! '));
  const found = [...changed, ...ignored].map(l => l.slice(3));
  if (!found.length) return git('rev-parse', 'HEAD').trim();
  if (allowDirty) {
    console.log(`Packing ${found.length} file(s) no commit holds (--allow-dirty): the zip is stamped "dirty" and cannot be signed.`);
    return 'dirty';
  }
  const shown = found.slice(0, 20).map(f => `  ${f}`).join('\n') + (found.length > 20 ? `\n  ...and ${found.length - 20} more` : '');
  throw new Error(`These files are not as the last commit holds them, so the zip would not match its commit:\n${shown}\nCommit them, remove them, or add them to .gitignore (outside a folder that ships). Nothing was packed. (npm run package -- --allow-dirty packs anyway, for a local look only.)`);
}

function main() {
  // Checked before anything is built, so a refused tree leaves dist/ as it was.
  const commit = buildCommit(root, process.argv.includes('--allow-dirty'));
  execFileSync(process.execPath, [join(root, 'tools', 'build.mjs')], { stdio: 'inherit' });

  rmSync(stage, { recursive: true, force: true });
  rmSync(zip, { force: true });
  mkdirSync(web, { recursive: true });

  // Apps this release hides (src/release.ts, the one list): their stand-alone pages and their code stay out of the
  // upload (leftOutPaths). Add-on apps (games and the like) are never in public/ at all: they come from the app store
  // (appstore-src/, tools/store-publish.mjs).
  const leftOut = leftOutPaths(readHiddenApps(readFileSync(join(root, 'src', 'release.ts'), 'utf8')));
  const outDir = join(root, 'out');

  // The web root: the built page minus the test-only authenticator and what the hidden apps leave out.
  cpSync(outDir, web, { recursive: true, filter: (src) => !/[\\/]authenticator\.[a-z]+$/.test(src) && !isLeftOut(relative(outDir, src).split(sep).join('/'), leftOut) });
  // The version and the commit it is built from: tools/release.mjs signs only a zip of this version and this commit.
  writeFileSync(join(web, 'version.json'), JSON.stringify({ version, commit }) + '\n');
  writeFileSync(join(web, 'storage.json'), JSON.stringify({ backend: 'server', api: '/api/store.php', auth: '/api/auth.php' }) + '\n');

  // Plain HTTP is sent to HTTPS before anything else (the sign-in cookie is only Secure over HTTPS).
  // The headers come from security-headers.json, the same list the build and the dev router use.
  const htaccess = ['<IfModule mod_headers.c>', ...headerList().map(([name, value]) => `  Header always set ${name} "${value.replace(/"/g, '\\"')}"`), '</IfModule>', ''].join('\n');
  writeFileSync(join(web, '.htaccess'), fromTemplate('htaccess.txt', { headers: htaccess }));

  // PHP settings for this folder (cPanel reads .user.ini): errors to the log, never into a page, where they would show
  // server paths (a POST over post_max_size prints its warning before any of our code runs).
  writeFileSync(join(web, '.user.ini'), ['display_errors = Off', 'log_errors = On', ''].join('\n'));

  // The doors: the only PHP inside public_html. Each hands over to the real file outside the web root.
  mkdirSync(join(web, 'api'), { recursive: true });
  for (const name of readdirSync(join(root, 'server', 'api')).filter(n => /^[a-z]+\.php$/.test(n))) {
    writeFileSync(join(web, 'api', name), `<?php\n// Door only: the real code lives outside the web root.\nrequire __DIR__ . '/../../tomlinos/api/${name}';\n`);
  }

  // The private folder.
  // vendor/ holds Anthropic's official Claude library and the HTTP client it recommends (installed by Composer from
  // server/composer.json; committed, so the zip needs nothing installed on the host).
  if (!existsSync(join(root, 'server', 'vendor', 'autoload.php'))) throw new Error('server/vendor is missing: run composer install in server/.');
  // books/: the Gutenberg list the Reader's library reads (server/api/books.php), kept out of the web root.
  // The Standard Webhooks package comes with its other languages, its tests and its spec (whose example signing secret
  // sets off secret scanners); only its PHP source and licence are needed to run, so only those are shipped.
  const webhooks = /[\\/]standard-webhooks[\\/]standard-webhooks[\\/](?!$|LICENSE$|composer\.json$|libraries$|libraries[\\/]php$|libraries[\\/]php[\\/]src([\\/]|$))/;
  // Every library's own samples, test data and tests are never loaded by the server, so they stay out too.
  const samples = /[\\/]vendor[\\/][^\\/]+[\\/][^\\/]+[\\/](examples|fixtures|tests?)([\\/]|$)/;
  for (const dir of ['api', 'lib', 'tools', 'vendor', 'books']) cpSync(join(root, 'server', dir), join(priv, dir), { recursive: true, filter: src => !webhooks.test(src) && !samples.test(src) });
  const example = readFileSync(join(root, 'server', 'config.example.php'), 'utf8');
  const dataLine = "'data_dir' => getenv('DESKTOP_DATA_DIR') ?: dirname(__DIR__, 2) . '/desktop-data',";
  if (!example.includes(dataLine)) throw new Error('config.example.php: the data_dir line changed; update tools/package.mjs.');
  writeFileSync(join(priv, 'config.example.php'), example
    .replace('The default is ../desktop-data, beside the repository (not inside it).', 'The default is tomlinos/data, beside public_html (not inside it).')
    .replace(dataLine, "'data_dir' => getenv('DESKTOP_DATA_DIR') ?: __DIR__ . '/data',"));
  mkdirSync(join(priv, 'data'), { recursive: true });
  // The version System update compares against (server/lib/updater.php).
  writeFileSync(join(priv, 'VERSION'), `${version}\n`);
  writeFileSync(join(priv, '.htaccess'), '# Belt and braces: this folder is outside the web root, but if a host ever serves it, refuse.\nRequire all denied\n');
  writeFileSync(join(priv, 'data', '.htaccess'), 'Require all denied\n');

  writeFileSync(join(stage, 'INSTALL.txt'), fromTemplate('INSTALL.txt', { version }));

  cpSync(join(root, 'LICENSE'), join(stage, 'LICENSE.txt'));
  cpSync(join(root, 'README.md'), join(stage, 'README.md'));

  // Sanity: nothing that must stay private ended up in the web root.
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const webFiles = walk(web).map((f) => relative(web, f).replaceAll('\\', '/'));
  const bad = webFiles.filter((f) => /authenticator\.|dev-router|config\.php|^lib\/|^tools\/|^models\//.test(f) ||(f.endsWith('.php') && !/^api\/[a-z]+\.php$/.test(f)));
  if (bad.length) throw new Error(`Must not be in public_html: ${bad.join(', ')}`);
  const stray = webFiles.filter((f) => isLeftOut(f, leftOut));
  if (stray.length) throw new Error(`A hidden app's page or code is in public_html: ${stray.slice(0, 3).join(', ')}`);
  const needed = staticImportsOfLeftOut(webFiles.filter((f) => f.endsWith('.js')).map((f) => ({ path: f, text: readFileSync(join(web, f), 'utf8') })), leftOut);
  if (needed.length) throw new Error(`A file that ships loads a hidden app's code at start, so it cannot be left out: ${needed.slice(0, 3).join(', ')}`);
  // Every PHP file in the web root is a door of three lines that hands over to tomlinos/, never real code.
  for (const f of webFiles.filter((x) => x.endsWith('.php'))) {
    const text = readFileSync(join(web, f), 'utf8');
    if (!/^<\?php\n\/\/ Door only[^\n]*\nrequire __DIR__ \. '\/\.\.\/\.\.\/tomlinos\/api\/[a-z]+\.php';\n$/.test(text)) throw new Error(`${f} is not a plain door file.`);
  }
  if (existsSync(join(priv, 'config.php'))) throw new Error('tomlinos/config.php must never ship.');

  writeZip(stage, zip);
  console.log(`Packaged ${webFiles.length} web files into ${relative(process.cwd(), zip)}`);
}

// Run as a command only (the tests load the rules above without building anything).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
