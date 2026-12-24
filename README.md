# pi-bash-head

Two small additions for the [pi coding agent](https://pi.dev) that work
around what the built-in `bash` tool loses, without overriding any
built-in tool:

1. **Bash head preview.** When `bash` output is truncated, pi keeps only
   the tail in the model-visible result (2000 lines / 50 KB) but writes
   the full output to a `pi-bash-<hex>.log` temp file. This extension's
   `tool_result` handler reads only the first 8192 bytes of that file
   and prepends the first 40 complete lines, marked:

   ```
   [head of full output — first 40 line(s) of /…/pi-bash-<hex>.log:]
   1
   2
   …
   40
   [head omitted above; tail below as before]
   <tail, as before>
   ```

2. **Temp-output sweeper.** On `session_start`, stale
   `pi-bash-<hex>.log` / `pi-output-<hex>.log` files in the OS temp
   directory are deleted: anything older than 7 days, and — if more
   than 200 remain — oldest-first, but never a file younger than 1 hour.
   Nothing else is ever touched.

## Behaviour notes

- Only `bash` results, only when `details.truncation.truncated` is set
  and a `details.fullOutputPath` string is present, and only when the
  result is exactly one text block. Nested calls (`parentToolCallId`
  set) are skipped, as is any result that already begins with the head
  or with a previous preview (idempotent).
- The preview re-emits `structuredContent` unchanged, so replacing
  `content` does not drop it. `details` is never patched.
- Everything is fail-open: a missing/unreadable full-output file, an
  empty head, or any unexpected event shape leaves the result untouched
  and never throws. The sweeper is best-effort `try/catch` throughout.
- The sweeper scans `os.tmpdir()` non-recursively, only regular files
  whose bare name matches `^pi-bash-[0-9a-f]+\.log$` or
  `^pi-output-[0-9a-f]+\.log$`.

## Install

From a local checkout:

```bash
pi install /path/to/pi-bash-head
```

Remove with `pi remove /path/to/pi-bash-head`.

## Usage

No commands. Load it and truncated `bash` results gain a head preview;
each session start sweeps stale temp logs.

```bash
pi-bolt -e ./src/index.ts -p "run bash: seq 1 5000" --no-session --offline
```

## Development

```bash
npm install
npm test          # core, index and sweep suites (node --experimental-strip-types)
npm run typecheck # tsc --noEmit (TypeScript 7.1.2)
```

`src/core.ts` is pure (no pi or Node imports) and unit-tested in
`test/core.test.ts`; `src/sweep.ts` is the non-pi filesystem driver for
the sweeper, tested against a real temp directory in
`test/sweep.test.ts`; `src/index.ts` is a thin adapter, tested with a
mock `pi` in `test/index.test.ts`.

## License

MIT — see [LICENSE](./LICENSE).
