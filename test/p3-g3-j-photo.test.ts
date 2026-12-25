// Photo Editor's filter window (filterguard.ts, filter-ui.ts): a failed worker answer used to leave Apply greyed with
// only Cancel; it now offers Try again. And each preview made a new copy of the whole part filtered (48 MB for a
// 4000 x 3000 photo); the pixels the last result came back in are now filled again and used for the next job, with
// the same pixels coming out.
// Run: node --test test/p3-g3-j-photo.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { answer, runFilter, type FilterJob } from '../src/apps/photoedit/filterjob.ts';
import { FilterPreview, FilterRunner, type WorkerLike } from '../src/apps/photoedit/filterguard.ts';
import { defaultValues, FILTER_TITLES, type FilterKind } from '../src/apps/photoedit/filter-ui.ts';

function picture(w: number, h: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 4) {
    d[i] = (i * 7) % 256;
    d[i + 1] = (i * 13) % 256;
    d[i + 2] = (i * 3) % 256;
    d[i + 3] = 255;
  }
  return d;
}

/** A stand-in worker that answers a little later, as the real one does; `fail` makes its next answer an error. */
function fakeWorker(seen: Uint8ClampedArray[], state: { fail: number }) {
  return (): WorkerLike => {
    const like: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: m => {
        const job = m as FilterJob;
        seen.push(job.data);
        setTimeout(() => {
          if (state.fail > 0) {
            state.fail--;
            like.onerror?.(new Error('out of memory'));
          } else like.onmessage?.({ data: answer(job) });
        }, 1);
      },
      terminate: () => undefined,
    };
    return like;
  };
}

test('C71: each preview after the first reuses the pixels the last result came in, and the pixels come out the same', async () => {
  const seen: Uint8ClampedArray[] = [];
  const runner = new FilterRunner(fakeWorker(seen, { fail: 0 }));
  const w = 16, h = 12;
  const original = picture(w, h);
  const kept = original.slice();
  try {
    for (const kind of Object.keys(FILTER_TITLES) as FilterKind[]) {
      seen.length = 0;
      const preview = new FilterPreview(runner, kind, original, w, h);
      const base: Record<string, number> = { ...defaultValues(kind), seed: 7 };
      const asks = [base, ...Object.keys(base).filter(k => k !== 'seed').map(k => ({ ...base, [k]: base[k] + 1 })), base];
      let last: Uint8ClampedArray | null = null;
      for (const values of asks) {
        assert.equal(await preview.request(values), true, kind);
        const direct = original.slice();
        runFilter(kind, { data: direct, width: w, height: h }, values);
        assert.deepEqual([...preview.result!], [...direct], `${kind} ${JSON.stringify(values)}: other pixels than a fresh run`);
        if (last) assert.equal(seen[seen.length - 1], last, `${kind}: a new copy was made for a later preview`);
        last = preview.result;
      }
      assert.deepEqual([...original], [...kept], 'the window\'s own copy of the pixels is never changed');
    }
  } finally {
    runner.close();
  }
});

test('C71: a failed answer can be tried again; a picture that changed cannot', async () => {
  const seen: Uint8ClampedArray[] = [];
  const state = { fail: 1 };
  const runner = new FilterRunner(fakeWorker(seen, state));
  const w = 8, h = 8;
  let same = true;
  const preview = new FilterPreview(runner, 'pixelate', picture(w, h), w, h, () => same);
  try {
    assert.equal(await preview.request({ size: 2 }), false);
    assert.equal(preview.error, 'The filter could not be run.');
    assert.equal(preview.mayRetry, true);
    assert.equal(preview.readyFor({ size: 2 }), false);
    // Try again: the same settings, asked again.
    assert.equal(await preview.request({ size: 2 }), true);
    assert.equal(preview.mayRetry, false);
    assert.equal(preview.error, null);
    assert.equal(preview.readyFor({ size: 2 }), true);
    const late = preview.request({ size: 3 });
    same = false;
    assert.equal(await late, false);
    assert.match(preview.error ?? '', /picture changed/);
    assert.equal(preview.mayRetry, false);
  } finally {
    runner.close();
  }
});

test('C71: the window shows Try again after a failure that asking again may mend, and hides it on the next ask', () => {
  const ui = readFileSync(new URL('../src/apps/photoedit/filter-ui.ts', import.meta.url), 'utf8');
  assert.match(ui, /h\('button', \{ type: 'button', class: 'btn', hidden: true \}, 'Try again'\)/);
  assert.match(ui, /retry\.hidden = !preview\.mayRetry;/);
  assert.match(ui, /clearTimeout\(timer\);\s*retry\.hidden = true;/);
});
