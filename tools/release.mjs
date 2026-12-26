// Signs a built TOMLIN OS zip for System update: run AFTER npm run package.
// Before that, test with PHP required:  REQUIRE_PHP=1 npm test  (without PHP the server tests would skip, which reads
// as a pass; REQUIRE_PHP=1 fails the run instead).
//   node tools/release.mjs "What's new, in plain words for the owner"            sign it, and print the steps to send it
//   node tools/release.mjs "What's new, in plain words for the owner" --github   sign it and send it to GitHub as well
// Writes releases/latest.json (signed with the private release key, which never leaves this PC). The zip goes up as a
// GitHub release of this repository; latest.json is committed, so every TOMLIN OS with the updater reads it from GitHub and
// offers the new version in the Application manager, under Updates. The zip must be on GitHub before latest.json is.
// If a step fails after the release was made, put the zip up again with: gh release upload <tag> <zip> --clobber
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const REPO = 'Matthew4509/tomlinos';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** One file out of a zip (as tools/zip.mjs writes it: stored or deflated), or null when the zip has no such file. */
export function zipFile(bytes, name) {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('The zip could not be read (it has no table of contents).');
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('The zip could not be read (its table of contents is damaged).');
    const method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30);
    const comment = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const entry = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if (entry === name) {
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const body = bytes.subarray(start, start + packed);
      return method === 8 ? inflateRawSync(body) : Buffer.from(body);
    }
    at += 46 + nameLength + extra + comment;
  }
  return null;
}

/**
 * Refuses a zip that is not the one to release: it must say (in its own public_html/version.json, written by
 * tools/package.mjs) that it is this version, built from the commit checked out now. An older zip left in dist/, one
 * built before the last commit, or one packed from a tree with changes (stamped "dirty") is never signed.
 */
export function checkBuild(bytes, version, head) {
  const file = zipFile(bytes, 'public_html/version.json');
  if (!file) throw new Error('The zip has no public_html/version.json, so what it holds cannot be checked. Run npm run package again.');
  let built;
  try {
    built = JSON.parse(file.toString('utf8'));
  } catch {
    throw new Error('The zip\'s version.json could not be read. Run npm run package again.');
  }
  if (built.version !== version) throw new Error(`The zip holds version ${built.version ?? '(none)'}, not ${version} as package.json says. Run npm run package again.`);
  if (!built.commit) throw new Error('The zip does not say which commit it was built from (it is older than this check). Run npm run package again.');
  if (built.commit === 'dirty') throw new Error('The zip was packed from changes no commit holds (npm run package --allow-dirty), so it cannot be signed. Commit them, then run npm run package again.');
  if (built.commit !== head) throw new Error(`The zip was built from commit ${String(built.commit).slice(0, 7)}, but ${head.slice(0, 7)} is checked out now. Run npm run package again.`);
}

/** How far this computer's clock may be from the network time when signing: a few minutes. */
const CLOCK_SLACK_MS = 5 * 60_000;

/**
 * Refuses to sign while this computer's clock is more than five minutes from the network time (the Date of an answer
 * from GitHub, given as text, or null when none came). A note or app list signed on a clock that ran fast would be
 * refused by every server until that date (server/lib/seen.php), so it is stopped here first (B1).
 */
export function checkClock(networkDate, now = new Date()) {
  const net = networkDate ? Date.parse(networkDate) : NaN;
  if (!Number.isFinite(net)) throw new Error('This computer\'s clock could not be checked against the network time (no answer from GitHub). Connect to the internet, then run this again. Nothing was signed.');
  const off = Math.round((now.getTime() - net) / 60_000);
  if (Math.abs(now.getTime() - net) > CLOCK_SLACK_MS) {
    throw new Error(`This computer's clock is ${Math.abs(off)} minutes ${off > 0 ? 'ahead of' : 'behind'} the network time (${new Date(net).toISOString()}). Set the clock right, then run this again. Nothing was signed.`);
  }
}

/** The time GitHub's answer is dated with (its Date line), or null when it could not be reached. */
export async function networkTime() {
  try {
    const answer = await fetch('https://api.github.com/', { method: 'HEAD', signal: AbortSignal.timeout(15_000) });
    return answer.headers.get('date');
  } catch {
    return null;
  }
}

/**
 * The release note that is signed. Its date is the full time it was made (UTC), not only the day: a server refuses a
 * note older than the newest it has seen (server/lib/updater.php), so a second release the same day can't be hidden by
 * replaying the first. The owner is shown the day alone (server/api/update.php).
 */
export function releaseNote({ version, notes, name, bytes, now = new Date() }) {
  return {
    version, date: now.toISOString(), notes,
    zip: `https://github.com/${REPO}/releases/download/v${version}/${name}`, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
  };
}

/**
 * The steps that send a signed release. The last commit takes only the feed file, whatever else is staged.
 * @returns {Array<[string, string[]]>}
 */
export function releaseSteps({ dir, version, notes, zip, head }) {
  const tag = `v${version}`;
  return [
    ['git', ['-C', dir, 'push']],
    ['gh', ['release', 'create', tag, zip, '--repo', REPO, '--target', head, '--latest', '--title', `TOMLIN OS ${version}`, '--notes', notes]],
    ['git', ['-C', dir, 'add', 'releases/latest.json']],
    ['git', ['-C', dir, 'commit', '-m', `Release ${version}`, '--', 'releases/latest.json']],
    ['git', ['-C', dir, 'push']],
  ];
}

async function main() {
  // The private key's file, kept outside every repository: set TOMLINOS_RELEASE_KEY to its full path before running this.
  const keyPath = process.env.TOMLINOS_RELEASE_KEY;
  if (!keyPath || !existsSync(keyPath)) {
    throw new Error('The release key was not found. Set TOMLINOS_RELEASE_KEY to the full path of the private key file (.pem), then run this again.');
  }
  const args = process.argv.slice(2);
  const github = args.includes('--github');
  const notes = args.filter(a => a !== '--github').join(' ').trim();
  if (!notes) throw new Error('Say what is new: node tools/release.mjs "What changed"');
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const name = `tomlinos-${version}.zip`;
  const zip = join(root, 'dist', name);
  if (!existsSync(zip)) throw new Error(`${zip} is missing: run npm run package first.`);
  const bytes = readFileSync(zip);
  // The source goes up first, so the release's tag points at the commit the zip was built from.
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  checkBuild(bytes, version, head);
  checkClock(await networkTime());
  const payload = Buffer.from(JSON.stringify(releaseNote({ version, notes, name, bytes })));
  const sig = sign(null, payload, createPrivateKey(readFileSync(keyPath)));
  const latest = join(root, 'releases', 'latest.json');
  mkdirSync(dirname(latest), { recursive: true });
  writeFileSync(latest, JSON.stringify({ release: payload.toString('base64'), sig: sig.toString('base64') }) + '\n');
  console.log(`Signed ${name}: ${latest}.`);

  const steps = releaseSteps({ dir: root, version, notes, zip, head });
  if (github) {
    for (const [cmd, a] of steps) execFileSync(cmd, a, { stdio: 'inherit' });
    console.log(`Sent. Every TOMLIN OS now offers ${version} (GitHub may take a few minutes to show the new note).`);
  } else {
    console.log('\nTo send it (or run this again with --github):');
    for (const [cmd, a] of steps) console.log(`  ${cmd} ${a.map(x => (/[\s"]/.test(x) ? `"${x.replaceAll('"', '\\"')}"` : x)).join(' ')}`);
  }
}

// Run as a command only (the tests load the checks above without signing anything).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
