// Task Manager, L8 (TM-P1-jobs): uploads, downloads, an Extract all and an AI answer still being written went on
// out of the Task Manager's sight. Now each is listed (src/shell/jobs.ts) with its name and how far it has got, and
// one that can be stopped is stopped from there with the same Stop its own window has. The real-browser check is the
// jobs step of browser-audit-taskmanager.mjs.
// Run: node --test test/audit4-l8-jobs.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JobList } from '../src/shell/jobs.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('L8 TM-P1-jobs: a job is listed with its name and progress until it ends', () => {
  const jobs = new JobList();
  let told = 0;
  jobs.changed.on(() => void told++);
  const up = jobs.start('Uploading');
  const ai = jobs.start('AI answer from Claude', { detail: 'Waiting for the first words', stop: () => {} });
  assert.deepEqual(jobs.list().map(j => [j.name, j.detail, j.fraction, j.canStop]), [
    ['Uploading', '', null, false],
    ['AI answer from Claude', 'Waiting for the first words', null, true],
  ]);
  up.update('3 of 20: photo.jpg', 0.15);
  assert.deepEqual(jobs.list()[0], { id: up.id, name: 'Uploading', detail: '3 of 20: photo.jpg', fraction: 0.15, stopping: false, canStop: false });
  up.update('25 of 20', 7);
  assert.equal(jobs.list()[0].fraction, 1, 'kept between 0 and 1');
  const before = told;
  up.update('25 of 20', 7);
  assert.equal(told, before, 'the same progress again tells nobody');
  up.end();
  up.update('late word', 0.5);
  assert.deepEqual(jobs.list().map(j => j.name), ['AI answer from Claude'], 'an ended job is gone, and a late word does not bring it back');
  ai.end();
  assert.deepEqual(jobs.list(), []);
});

test('L8 TM-P1-jobs: Stop runs the job\'s own stop once asked, and a job with none cannot be stopped', () => {
  const jobs = new JobList();
  let stops = 0;
  const extract = jobs.start('Extracting photos.zip', { stop: () => void stops++ });
  const plain = jobs.start('Uploading');
  assert.equal(jobs.stop(plain.id), false);
  assert.equal(jobs.stop(extract.id), true);
  assert.equal(stops, 1);
  assert.equal(jobs.list()[0].stopping, true, 'shown as stopping until it ends');
  extract.end();
  assert.equal(jobs.stop(extract.id), false, 'an ended job is not stopped again');
  assert.equal(stops, 1);
});

test('L8 TM-P1-jobs: uploads, downloads, Extract all and AI answers are listed, and the Task Manager shows and stops them', () => {
  const transfer = read('src/shell/transfer.ts');
  assert.match(transfer, /new Job\(this\.host, 'Uploading', this\.shell\.jobs\)/);
  assert.match(transfer, /new Job\(this\.host, 'Preparing download', this\.shell\.jobs\)/);
  assert.match(transfer, /jobs\?\.start\(title, \{ stop: \(\) => this\.cancel\(\) \}\)/, 'the panel\'s Cancel is the Stop');
  assert.match(read('src/apps/archive.ts'), /shell\.jobs\.start\(`Extracting \$\{archiveName\}`, \{ stop: stopExtract \}\)/);
  assert.match(read('src/apps/aichat/agentpane.ts'), /shell\.jobs\.start\(`AI answer from \$\{by\}`/);
  const tm = read('src/apps/taskmanager.ts');
  assert.match(tm, /shell\.jobs\.changed\.on\(paintJobs, app\.signal\)/);
  assert.match(tm, /shell\.jobs\.stop\(/);
  assert.match(tm, /No background jobs are running\./);
});
