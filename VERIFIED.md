# VERIFIED — pi-bash-head

Run 2026-12-23. Commands were run from
`/Users/david.guevara/Developer/pi/pi-bash-head` unless noted. No git
init/push was done, and nothing was installed into pi settings (the
parent handles repo + install). A local `npm install --ignore-scripts`
was run so `npm test` / `tsc` could execute; `node_modules/` is
gitignored.

## 1. RED first — tests written before any `src/` file existed

```
$ node --experimental-strip-types test/core.test.ts
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/Users/david.guevara/Developer/pi/pi-bash-head/src/core.ts' imported from /Users/david.guevara/Developer/pi/pi-bash-head/test/core.test.ts
    code: 'ERR_MODULE_NOT_FOUND'

$ node --experimental-strip-types test/index.test.ts
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/Users/david.guevara/Developer/pi/pi-bash-head/src/index.ts' …

$ node --experimental-strip-types test/sweep.test.ts
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/Users/david.guevara/Developer/pi/pi-bash-head/src/sweep.ts' …
```

`src/core.ts`, `src/sweep.ts` and `src/index.ts` were then implemented;
all suites went green (see §3).

## 2. Install

```
$ timeout 120 npm install --ignore-scripts
added 123 packages, and audited 124 packages in 2s
2 moderate severity vulnerabilities
exit=0
$ grep '"version"' node_modules/typescript/package.json
    "version": "7.1.2",
```

## 3. Unit tests

```
$ npm test
ℹ tests 32
ℹ pass 32
ℹ fail 0
ℹ tests 14
ℹ pass 14
ℹ fail 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
```

- `test/core.test.ts` (32): constants (`HEAD_LINES` 40, `HEAD_MAX_BYTES`
  8192, retention 7 days / 200 / 1 hour, anchored non-global regexes),
  `headFromBytes` (empty, wrong types, zero/negative/non-numeric caps,
  exact line counts, 40-line cap, partial last line, byte cap cutting a
  line, Uint8Array/CRLF, delimiters), `buildHeadPreview` (exact format,
  single-line wording, invalid count fallback, hostile head/path/text),
  `isSweepCandidate` (16-hex and short hex yes; `pi-bash-XYZ`,
  `pi-bash-.log`, uppercase hex, `.txt`, other prefixes, path-like
  `a/pi-bash-….log` no), `planSweep` (strictly-older age expiry,
  oldest-first count cap, fresh-file floor and at-floor boundary,
  age-before-count, hostile caps/containers/entries, zero caps,
  duplicates, no input mutation).
- `test/index.test.ts` (14): mock-`pi` `tool_result` skips
  (non-bash, `parentToolCallId`, not truncated, no `fullOutputPath`,
  multi-block / non-text / empty content, already-headed,
  already-previewed), head prepended with `structuredContent`
  re-emitted and `details` untouched (real temp file, lines 1–100),
  short-file line count, missing/empty/partial full-output file
  fail-open, hostile events never throw; `session_start` registered
  and resolves.
- `test/sweep.test.ts` (3): against a real temp dir with `utimes`-set
  mtimes — only age-expired candidates deleted (non-candidates,
  fresh files and a candidate-named subdirectory kept), lowered count
  cap deletes oldest-first but keeps a fresh file, missing/hostile
  dir returns `[]`.

## 4. Typecheck (TypeScript 7.1.2)

```
$ ./node_modules/.bin/tsc --noEmit
(no output)
tsc_exit=0
$ npm run typecheck
> tsc --noEmit
typecheck_exit=0
```

## 5. Live `pi-bolt -e` — head preview reaches the model

First attempt, `timeout 45 pi-bolt -e ./src/index.ts -p "run bash: seq 1 5000" --no-session --offline`:
bash ran and truncation fired (model reported "harness displayed the
last 2000 lines, 3001–5000; full output saved to …/pi-bash-*.log"), but
the model summarised instead of quoting the tool result, so the head
preview was not visible in the response. Retried with a verbatim-quote
prompt:

```
$ timeout 45 pi-bolt -e ./src/index.ts -p "Run the bash command: seq 1 5000. Then quote VERBATIM the first 42 lines of the tool result you received, exactly as shown, including any bracketed header lines. Do not summarise or omit any line." --no-session --offline
[head of full output — first 40 line(s) of /var/folders/rl/kbxnq2811kbdsvwrhtsv382c0000gn/T/pi-output-96569-ACiM9X/pi-bash-b784fe0ce9dd6ef5.log:]
1
2
3
4
5
6
7
8
9
10
11
12
13
14
15
16
17
18
19
20
21
22
23
24
25
26
27
28
29
30
31
32
33
34
35
36
37
38
39
40
[head omitted above; tail below as before]
live3_exit=0
```

The 42 quoted lines are exactly the marker, lines 1–40, and the
omission line; the tail (3001–5000) follows in the tool result, as a
second verbatim-quote run confirmed ("Last 3 lines: 4999 / 5000 /
[Showing lines 3001-5000 of 5000. Full output: …]"). This proves the
truncation fired, the head was read from `details.fullOutputPath`, and
the model received both head and tail.

## 6. Mutation checks

### 6a. Age-check direction flipped (`>` → `<` in `planSweep`)

```
✖ deletes age-expired files only (strictly older than maxAgeMs)
✖ deletes oldest-first when over the count cap
✖ never deletes fresh files for the count cap (floor)
✖ treats exactly-at-floor files as fresh for the count cap
✖ applies age expiry before the count cap
✖ does nothing at or under the count cap
✖ skips hostile entries without throwing
✖ honours zero caps as valid (age > 0 expires; count 0 empties floor-eligible)
✖ deduplicates repeated names
ℹ tests 32
ℹ pass 23
ℹ fail 9
```

The sweep driver also failed (`ℹ pass 1 / ℹ fail 2`). The `>` was
restored (grep-confirmed) and `npm test` went green again.

### 6b. `HEAD_LINES` flipped 40 → 39

```
✖ exports the specified head and retention values
✖ caps at HEAD_LINES (40) lines
ℹ tests 32
ℹ pass 30
ℹ fail 2
✖ prepends the head, re-emits structuredContent and leaves details untouched
ℹ tests 14
ℹ pass 13
ℹ fail 1
```

`HEAD_LINES` was restored to 40 and the final run was:

```
$ npm test
ℹ tests 32 / ℹ pass 32 / ℹ fail 0
ℹ tests 14 / ℹ pass 14 / ℹ fail 0
ℹ tests 3  / ℹ pass 3  / ℹ fail 0
restored_npm_test_exit=0
```

## 7. Symlink fix — `lstat` in `sweepTempOutputs` (HIGH)

`src/sweep.ts` used `stat()` (follows symlinks) at line 46, so a
candidate-named symlink to an old regular file was treated as a
regular file (age from the target) and `unlink`ed. Changed to
`lstat` in `sweepTempOutputs` (`import { lstat, readdir, unlink }`),
so `info.isFile()` is false for symlinks and they are never planned
for deletion. No other behaviour changed; the first-head-line
idempotency guard was left untouched.

Regression test in `test/sweep.test.ts`:
`preserves candidate-named symlinks to a file and to a directory
while deleting a real candidate file` — old targets (`NOW - 8 * DAY`)
behind candidate-named symlinks (`pi-bash-eeee5555eeee5555.log` →
regular file, `pi-output-ffff6666ffff6666.log` → directory) plus a
real old candidate file. Asserts `deleted` is exactly the real file,
both symlinks still `lstat().isSymbolicLink()`, and both targets
still exist.

### 7a. RED — `stat()` restored (before the fix)

```
$ timeout 60 node --experimental-strip-types test/sweep.test.ts
▶ sweepTempOutputs
  ✔ deletes only age-expired candidates, leaving other names, fresh files and directories (5.337625ms)
  ✔ enforces a lowered count cap oldest-first but never deletes fresh files (1.971584ms)
  ✖ preserves candidate-named symlinks to a file and to a directory while deleting a real candidate file (1.782917ms)
  ✔ returns [] without throwing for a missing or hostile directory (0.161833ms)
✖ sweepTempOutputs (10.473667ms)
ℹ tests 4
ℹ suites 1
ℹ pass 3
ℹ fail 1
✖ failing tests:
test at test/sweep.test.ts:80:2
✖ preserves candidate-named symlinks to a file and to a directory while deleting a real candidate file (1.782917ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected
    [
      'pi-bash-aaaa1111aaaa1111.log',
  +   'pi-bash-eeee5555eeee5555.log'
    ]
exit=1
```

### 7b. GREEN — `lstat` restored

```
$ timeout 60 node --experimental-strip-types test/sweep.test.ts
▶ sweepTempOutputs
  ✔ deletes only age-expired candidates, leaving other names, fresh files and directories (4.831584ms)
  ✔ enforces a lowered count cap oldest-first but never deletes fresh files (1.641834ms)
  ✔ preserves candidate-named symlinks to a file and to a directory while deleting a real candidate file (1.159583ms)
  ✔ returns [] without throwing for a missing or hostile directory (0.153125ms)
✔ sweepTempOutputs (8.98925ms)
ℹ tests 4
ℹ suites 1
ℹ pass 4
ℹ fail 0
sweep_exit=0
```

Final verification after the `lstat` restore (grep-confirmed:
`src/sweep.ts:11 import { lstat, readdir, unlink }`, `:46 await lstat`):

```
$ timeout 120 npm test
ℹ tests 32 / ℹ pass 32 / ℹ fail 0
ℹ tests 14 / ℹ pass 14 / ℹ fail 0
ℹ tests 4  / ℹ pass 4  / ℹ fail 0
npm_test_exit=0
$ timeout 120 ./node_modules/.bin/tsc --noEmit
(no output)
tsc_exit=0
```

## Not yet verified

- Live sweeper against the real `os.tmpdir()` over 7 days (the driver
  is covered against a real temp directory with fake mtimes, and the
  `session_start` handler was exercised in `pi-bolt -e` runs without
  error, but no stale real `pi-bash-*` file was observed being deleted
  live).
- Install via `pi install <local path>` (parent handles repo + install).
