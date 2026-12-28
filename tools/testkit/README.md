# Test kit for the model runs (phases 12 to 15)

Runs the fixed tasks against TOMLIN OS in a real Chrome with a real model, and writes the results to
`TESTS-2026-MOE\` in the project folder (git does not keep it). It makes its own desktop with a new, empty data folder
for each run and removes it afterwards, so no one's files are touched.

## What to install on the PC that runs the tests

1. Node.js 22.18 or later.
2. PHP 8.4 or later (on Windows the portable build is enough). If `php` is not on PATH, add `--php C:\path\php.exe`.
3. Google Chrome.
4. llama.cpp's `llama-server`, build b12977 or later (Qwen4 needs it), the CUDA or Vulkan build for the graphics card.
5. This project, then in its folder: `npm ci` and `npm run build`.
6. The model files, copied to `D:\TOMLIN\models\chat` (or give another folder with `--models-dir`). A split model needs
   all its parts. Nothing here downloads a model for llama-server.

See what is found, and check the kit itself with no model (every task should pass):

    node tools/testkit/models.mjs --list
    node tools/testkit/run.mjs --selftest

Keep the PC otherwise idle while measuring. A Chrome window opens and works by itself: leave it be.

## One command per phase

In the lines below, `LLAMA` stands for the full path of `llama-server.exe`.

Phase 12, the models M1 to M5, two runs each (`RESULTS-1.md`):

    node tools/testkit/models.mjs --llama LLAMA --test M1 M2 M3 M4 M5

Phase 13, M6 to M10, then the built-in models (`RESULTS-2.md`):

    node tools/testkit/models.mjs --llama LLAMA --test M6 M7 M8 M9 M10
    node tools/testkit/run.mjs --browser-model Qwen3.5-4B-q4f32_1-MLC
    node tools/testkit/run.mjs --browser-model gemma-2-2b-it-q4f32_1-MLC

The built-in models are downloaded by the browser from Hugging Face the first time (about 2.4 and 1.5 GB) and kept in
`TESTS-2026-MOE\chrome-profile`. Qwen 3.5 9B (about 6.4 GB of graphics memory) can be added the same way with its id
from the AI Models window. Then write `RANKING.md` from the two results files.

The picture checks of phase 9 (a model that reads pictures):

    node tools/testkit/models.mjs --llama LLAMA --test V1 --only image --out TESTS-2026-MOE\pictures

Phase 14, the browser speeds (before a change, and again after it, on the same PC):

    node tools/testkit/speed.mjs --label "before"

Phase 15, the graded questions and the walk: see `grade.md`.

## Useful flags

| Flag | What it does |
|---|---|
| `--runs 1` | One run instead of two. |
| `--only help,document` | Only those groups (help, document, image, cad, file, spike). |
| `--task D1,S9` | Only those tasks. |
| `--resume` | Skips tasks already in the results, after a run was cut short. |
| `--timeout 1800` | Seconds before an answer is stopped (900 when not given). |
| `--ngl`, `--n-cpu-moe`, `--threads`, `--ctx` | models.mjs: how llama-server is started. |
| `--flag "--cache-type-k q8_0"` | models.mjs: any other llama-server flag (may be repeated). |
| `--headless` | No window. Not for the built-in models or the speeds. |

The `--n-cpu-moe` figures in `models.mjs` are first guesses for a 12 GB card. If a model does not load, raise it (see
`TESTS-2026-MOE\llama-<model>.log`); if the card has room to spare, lower it.

A server started another way can be tested too: `node tools/testkit/run.mjs --runner http://127.0.0.1:8080
--model-label NAME`. Tomlin can start llama-server itself and offers it at an address of its own: give that address.
The kit does not need Tomlin.

## Reading the results

- `<model>-run<n>.json`: every task's answer, tool calls, cards, seconds, tokens a second and checks.
- `RESULTS-1.md`, `RESULTS-2.md`: passes by group, tokens a second, the faults seen, and what is left to check by eye
  (with the pictures in `shots\`).
- "Pass" is what a machine can check: the right tool and arguments, the file afterwards, a refusal where there must be
  one. A drawing that passes still needs looking at.
- A card the task does not expect is answered Not now, and listed under faults.
- For a built-in model only the tools' names can be seen, not their arguments, and its write speed is the app's own
  "pieces a second" (rough, and blank for very short answers): `speed.mjs` measures speed properly.
- With Allow auto-save on, Photo Editor asks before flattening layers into a `.png`; the kit presses Save flat.
- TOMLIN OS gives a runner 240 seconds for one step of an answer. On a PC too slow for that, the answer is marked as a
  fault.
