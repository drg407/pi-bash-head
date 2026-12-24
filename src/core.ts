/**
 * pi-bash-head — pure core.
 *
 * No imports from pi packages and no Node imports. Every function is
 * defensive: wrong types, missing fields, non-numeric or negative caps,
 * empty values and delimiters never throw.
 *
 * Two features live here:
 *  1. Head preview for truncated `bash` results — the built-in tool keeps
 *     only the tail of a truncated result, so the first lines are rebuilt
 *     from the first bytes of its full-output temp file.
 *  2. A retention plan for stale `pi-bash-*.log` / `pi-output-*.log`
 *     temp files. The filesystem driver lives in ./sweep.ts.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Number of complete head lines prepended to a truncated bash result. */
export const HEAD_LINES = 40;

/** Maximum bytes read from the full-output file to build the head preview. */
export const HEAD_MAX_BYTES = 8192;

/** Temp-output files older than this are deleted on sweep. */
export const RETENTION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** More than this many candidate files triggers the count cap. */
export const RETENTION_MAX_COUNT = 200;

/** The count cap never deletes files younger than this. */
export const COUNT_FLOOR_MS = 60 * 60 * 1000;

/** Only `pi-bash-<hex>.log` files are sweep candidates. */
export const PI_BASH_LOG_RE = /^pi-bash-[0-9a-f]+\.log$/;

/** Only `pi-output-<hex>.log` files are sweep candidates. */
export const PI_OUTPUT_LOG_RE = /^pi-output-[0-9a-f]+\.log$/;

// ---------------------------------------------------------------------------
// Defensive helpers
// ---------------------------------------------------------------------------

function isFiniteNonNegativeNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

// ---------------------------------------------------------------------------
// Head preview
// ---------------------------------------------------------------------------

/**
 * First `maxLines` complete (newline-terminated) lines within the first
 * `maxBytes` bytes of `bytes`. A final segment without a trailing newline
 * is partial — it may have been cut by the byte cap — and is dropped.
 * Returns "" for empty or wrong-typed input, or non-positive caps.
 */
export function headFromBytes(bytes: Buffer | Uint8Array, maxLines: number, maxBytes: number): string {
	if (!(bytes instanceof Uint8Array)) return "";
	if (!isFiniteNonNegativeNumber(maxLines) || !isFiniteNonNegativeNumber(maxBytes)) return "";
	const lineCap = Math.floor(maxLines);
	const byteCap = Math.floor(maxBytes);
	if (lineCap === 0 || byteCap === 0) return "";
	const text = new TextDecoder("utf-8").decode(bytes.subarray(0, byteCap));
	if (text.length === 0) return "";
	const parts = text.split("\n");
	// The last segment is either the empty artefact of a trailing newline
	// or a partial line without a terminator: never a complete line.
	parts.pop();
	if (parts.length === 0) return "";
	return parts
		.slice(0, lineCap)
		.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
		.join("\n");
}

/**
 * Prepend a head preview to the (tail-only) model-visible text:
 *
 *   [head of full output — first <k> line(s) of <path>:]
 *   <head>
 *   [head omitted above; tail below as before]
 *   <originalText>
 *
 * Fail-safe: with an empty/wrong-typed head or a wrong-typed path or
 * original text, returns the original text (or "" when that is not a
 * string). An invalid `headLineCount` falls back to the head's own
 * line count. Idempotency is the caller's guard, not this function's.
 */
export function buildHeadPreview(head: string, originalText: string, fullOutputPath: string, headLineCount: number): string {
	if (typeof head !== "string" || head.length === 0 || typeof fullOutputPath !== "string" || fullOutputPath.length === 0) {
		return typeof originalText === "string" ? originalText : "";
	}
	if (typeof originalText !== "string") return "";
	const k =
		typeof headLineCount === "number" && Number.isFinite(headLineCount) && Number.isInteger(headLineCount) && headLineCount > 0
			? headLineCount
			: head.split("\n").length;
	return `[head of full output — first ${k} line(s) of ${fullOutputPath}:]\n${head}\n[head omitted above; tail below as before]\n${originalText}`;
}

// ---------------------------------------------------------------------------
// Temp-output sweep plan
// ---------------------------------------------------------------------------

/** True only for bare `pi-bash-<hex>.log` / `pi-output-<hex>.log` names. */
export function isSweepCandidate(name: string): boolean {
	if (typeof name !== "string" || name.length === 0) return false;
	return PI_BASH_LOG_RE.test(name) || PI_OUTPUT_LOG_RE.test(name);
}

export interface SweepEntry {
	name: string;
	mtimeMs: number;
}

/**
 * Pure retention plan: names to delete, oldest-first for the count pass.
 *
 * 1. Age pass — entries strictly older than `maxAgeMs` are deleted.
 * 2. Count pass — if more than `maxCount` entries remain, delete
 *    oldest-first, but only entries strictly older than `countFloorMs`.
 *    Fresh files are never deleted to satisfy the count cap.
 *
 * Non-candidate names and malformed entries are skipped. Hostile input
 * (non-array entries, wrong-typed or non-numeric/negative caps, a
 * non-integer `maxCount`) returns [] and never throws. The input array
 * is not mutated.
 */
export function planSweep(
	entries: { name: string; mtimeMs: number }[],
	nowMs: number,
	maxAgeMs: number,
	maxCount: number,
	countFloorMs: number,
): string[] {
	if (!Array.isArray(entries)) return [];
	if (!isFiniteNonNegativeNumber(nowMs) || !isFiniteNonNegativeNumber(maxAgeMs) || !isFiniteNonNegativeNumber(countFloorMs)) {
		return [];
	}
	if (!isFiniteNonNegativeNumber(maxCount) || !Number.isInteger(maxCount)) return [];

	const valid: SweepEntry[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
		const name = (entry as SweepEntry).name;
		const mtimeMs = (entry as SweepEntry).mtimeMs;
		if (typeof name !== "string" || !isSweepCandidate(name)) continue;
		if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs)) continue;
		if (seen.has(name)) continue;
		seen.add(name);
		valid.push({ name, mtimeMs });
	}

	const toDelete: string[] = [];
	const remaining: SweepEntry[] = [];
	for (const entry of valid) {
		if (nowMs - entry.mtimeMs > maxAgeMs) toDelete.push(entry.name);
		else remaining.push(entry);
	}

	if (remaining.length > maxCount) {
		const excess = remaining.length - maxCount;
		const oldestFirst = [...remaining].sort((a, b) => a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		let deletedForCount = 0;
		for (const entry of oldestFirst) {
			if (deletedForCount >= excess) break;
			if (nowMs - entry.mtimeMs > countFloorMs) {
				toDelete.push(entry.name);
				deletedForCount += 1;
			}
		}
	}

	return toDelete;
}
