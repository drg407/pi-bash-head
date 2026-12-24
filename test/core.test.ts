import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	COUNT_FLOOR_MS,
	HEAD_LINES,
	HEAD_MAX_BYTES,
	PI_BASH_LOG_RE,
	PI_OUTPUT_LOG_RE,
	RETENTION_MAX_AGE_MS,
	RETENTION_MAX_COUNT,
	buildHeadPreview,
	headFromBytes,
	isSweepCandidate,
	planSweep,
} from "../src/core.ts";

const NOW = 1_000_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("constants", () => {
	it("exports the specified head and retention values", () => {
		assert.equal(HEAD_LINES, 40);
		assert.equal(HEAD_MAX_BYTES, 8192);
		assert.equal(RETENTION_MAX_AGE_MS, 7 * DAY);
		assert.equal(RETENTION_MAX_COUNT, 200);
		assert.equal(COUNT_FLOOR_MS, HOUR);
	});

	it("exports anchored, non-global hex log regexes", () => {
		assert.equal(PI_BASH_LOG_RE.source, "^pi-bash-[0-9a-f]+\\.log$");
		assert.equal(PI_OUTPUT_LOG_RE.source, "^pi-output-[0-9a-f]+\\.log$");
		assert.equal(PI_BASH_LOG_RE.global, false);
		assert.equal(PI_OUTPUT_LOG_RE.global, false);
	});
});

describe("headFromBytes", () => {
	it("returns empty string for an empty buffer", () => {
		assert.equal(headFromBytes(Buffer.alloc(0), HEAD_LINES, HEAD_MAX_BYTES), "");
	});

	it("returns empty string for wrong types", () => {
		assert.equal(headFromBytes(null as never, 10, 8192), "");
		assert.equal(headFromBytes(undefined as never, 10, 8192), "");
		assert.equal(headFromBytes("a\nb\n" as never, 10, 8192), "");
		assert.equal(headFromBytes(42 as never, 10, 8192), "");
		assert.equal(headFromBytes({} as never, 10, 8192), "");
		assert.equal(headFromBytes([] as never, 10, 8192), "");
		assert.equal(headFromBytes(true as never, 10, 8192), "");
	});

	it("returns empty string for zero, negative or non-numeric caps", () => {
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), 0, 8192), "");
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), -1, 8192), "");
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), 10, 0), "");
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), 10, -5), "");
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), Number.NaN, 8192), "");
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), 10, Number.NaN), "");
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), "10" as never, 8192), "");
		assert.equal(headFromBytes(Buffer.from("a\nb\n"), 10, "8192" as never), "");
	});

	it("returns the first N complete lines", () => {
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree\n"), 2, 8192), "one\ntwo");
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree\n"), 10, 8192), "one\ntwo\nthree");
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree\n"), 3, 8192), "one\ntwo\nthree");
	});

	it("caps at HEAD_LINES (40) lines", () => {
		const text = Array.from({ length: 45 }, (_, i) => String(i + 1)).join("\n") + "\n";
		const head = headFromBytes(Buffer.from(text), HEAD_LINES, HEAD_MAX_BYTES);
		assert.equal(head.split("\n").length, 40);
		assert.equal(head.split("\n")[0], "1");
		assert.equal(head.split("\n")[39], "40");
		assert.ok(!head.endsWith("\n"));
	});

	it("drops a partial last line with no trailing newline", () => {
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree"), 10, 8192), "one\ntwo");
		assert.equal(headFromBytes(Buffer.from("only"), 10, 8192), "");
	});

	it("respects the byte cap and drops the line cut by it", () => {
		// "one\ntwo\n" is 8 bytes: both lines complete within 8 bytes.
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree\n"), 10, 8), "one\ntwo");
		// 7 bytes is "one\ntwo" — "two" has no terminator yet.
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree\n"), 10, 7), "one");
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree\n"), 10, 4), "one");
		assert.equal(headFromBytes(Buffer.from("one\ntwo\nthree\n"), 10, 3), "");
	});

	it("accepts a plain Uint8Array and normalises CRLF", () => {
		assert.equal(headFromBytes(new TextEncoder().encode("a\r\nb\r\n"), 10, 8192), "a\nb");
		assert.equal(headFromBytes(new TextEncoder().encode("x\ny\n"), 10, 8192), "x\ny");
	});

	it("preserves delimiter characters as ordinary chars", () => {
		assert.equal(headFromBytes(Buffer.from("a|b\nc|d\n"), 10, 8192), "a|b\nc|d");
	});
});

describe("buildHeadPreview", () => {
	it("formats the preview exactly as specified", () => {
		assert.equal(
			buildHeadPreview("1\n2", "3001\n3002", "/tmp/pi-bash-0123abcd.log", 2),
			"[head of full output — first 2 line(s) of /tmp/pi-bash-0123abcd.log:]\n1\n2\n[head omitted above; tail below as before]\n3001\n3002",
		);
	});

	it("uses line(s) wording for a single line", () => {
		assert.equal(
			buildHeadPreview("only", "tail", "/tmp/pi-bash-0123abcd.log", 1),
			"[head of full output — first 1 line(s) of /tmp/pi-bash-0123abcd.log:]\nonly\n[head omitted above; tail below as before]\ntail",
		);
	});

	it("falls back to the head line count when the count is invalid", () => {
		assert.equal(
			buildHeadPreview("a\nb\nc", "tail", "/tmp/pi-bash-0123abcd.log", 0 as never),
			"[head of full output — first 3 line(s) of /tmp/pi-bash-0123abcd.log:]\na\nb\nc\n[head omitted above; tail below as before]\ntail",
		);
		assert.equal(
			buildHeadPreview("a\nb", "tail", "/tmp/pi-bash-0123abcd.log", Number.NaN as never),
			"[head of full output — first 2 line(s) of /tmp/pi-bash-0123abcd.log:]\na\nb\n[head omitted above; tail below as before]\ntail",
		);
	});

	it("returns the original text when the head is empty or wrong-typed", () => {
		assert.equal(buildHeadPreview("", "tail", "/tmp/pi-bash-0123abcd.log", 0), "tail");
		assert.equal(buildHeadPreview(null as never, "tail", "/tmp/pi-bash-0123abcd.log", 1), "tail");
		assert.equal(buildHeadPreview(42 as never, "tail", "/tmp/pi-bash-0123abcd.log", 1), "tail");
	});

	it("returns the original text when path or original text are wrong-typed", () => {
		assert.equal(buildHeadPreview("head", "tail", null as never, 1), "tail");
		assert.equal(buildHeadPreview("head", "tail", 42 as never, 1), "tail");
		assert.equal(buildHeadPreview("head", 42 as never, "/tmp/pi-bash-0123abcd.log", 1), "");
	});
});

describe("isSweepCandidate", () => {
	it("accepts pi-bash- and pi-output- hex .log names", () => {
		assert.equal(isSweepCandidate("pi-bash-0123456789abcdef.log"), true);
		assert.equal(isSweepCandidate("pi-bash-abc123.log"), true);
		assert.equal(isSweepCandidate("pi-bash-0.log"), true);
		assert.equal(isSweepCandidate("pi-output-0123456789abcdef.log"), true);
		assert.equal(isSweepCandidate("pi-output-deadbeef.log"), true);
	});

	it("rejects non-hex, empty, wrong-extension and other prefixes", () => {
		assert.equal(isSweepCandidate("pi-bash-XYZ.log"), false);
		assert.equal(isSweepCandidate("pi-bash-ABCDEF.log"), false);
		assert.equal(isSweepCandidate("pi-bash-.log"), false);
		assert.equal(isSweepCandidate("pi-bash-abcdef.txt"), false);
		assert.equal(isSweepCandidate("pi-bash-abcdef.LOG"), false);
		assert.equal(isSweepCandidate("pi-output-abcdef.txt"), false);
		assert.equal(isSweepCandidate("other-abcdef.log"), false);
		assert.equal(isSweepCandidate("pi-bash-abc def.log"), false);
		assert.equal(isSweepCandidate("pi-bash-abcdef.log.bak"), false);
		assert.equal(isSweepCandidate(""), false);
	});

	it("rejects path-like names (never subdirectories)", () => {
		assert.equal(isSweepCandidate("a/pi-bash-0123abcd.log"), false);
		assert.equal(isSweepCandidate("/tmp/pi-bash-0123abcd.log"), false);
		assert.equal(isSweepCandidate("../pi-bash-0123abcd.log"), false);
	});

	it("rejects wrong types without throwing", () => {
		assert.equal(isSweepCandidate(null as never), false);
		assert.equal(isSweepCandidate(undefined as never), false);
		assert.equal(isSweepCandidate(42 as never), false);
		assert.equal(isSweepCandidate({} as never), false);
		assert.equal(isSweepCandidate([] as never), false);
	});
});

describe("planSweep", () => {
	const entry = (name: string, mtimeMs: number) => ({ name, mtimeMs });

	it("deletes age-expired files only (strictly older than maxAgeMs)", () => {
		const expired = entry("pi-bash-aaaa1111.log", NOW - RETENTION_MAX_AGE_MS - 1);
		const exactly = entry("pi-bash-bbbb2222.log", NOW - RETENTION_MAX_AGE_MS);
		const fresh = entry("pi-bash-cccc3333.log", NOW - HOUR);
		assert.deepEqual(planSweep([expired, exactly, fresh], NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), [
			"pi-bash-aaaa1111.log",
		]);
	});

	it("deletes oldest-first when over the count cap", () => {
		const entries = [
			entry("pi-bash-00000003.log", NOW - 3 * HOUR),
			entry("pi-bash-00000001.log", NOW - 5 * HOUR),
			entry("pi-bash-00000004.log", NOW - 2 * HOUR),
			entry("pi-bash-00000002.log", NOW - 4 * HOUR),
		];
		// Keep 2, delete the 2 oldest (5h then 4h).
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, 2, COUNT_FLOOR_MS), [
			"pi-bash-00000001.log",
			"pi-bash-00000002.log",
		]);
	});

	it("never deletes fresh files for the count cap (floor)", () => {
		const entries = [
			entry("pi-bash-00000001.log", NOW - 2 * HOUR),
			entry("pi-bash-00000002.log", NOW - 10 * 60 * 1000),
			entry("pi-bash-00000003.log", NOW - 5 * 60 * 1000),
			entry("pi-bash-00000004.log", NOW),
		];
		// Excess is 2, but only one file is older than the 1h floor.
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, 2, COUNT_FLOOR_MS), ["pi-bash-00000001.log"]);
	});

	it("treats exactly-at-floor files as fresh for the count cap", () => {
		const entries = [
			entry("pi-bash-00000001.log", NOW - HOUR),
			entry("pi-bash-00000002.log", NOW - HOUR),
			entry("pi-bash-00000003.log", NOW - HOUR),
		];
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, 1, COUNT_FLOOR_MS), []);
	});

	it("applies age expiry before the count cap", () => {
		const entries = [
			entry("pi-bash-eeee5555.log", NOW - 8 * DAY),
			entry("pi-bash-00000001.log", NOW - 5 * HOUR),
			entry("pi-bash-00000002.log", NOW - 4 * HOUR),
		];
		// Expired file leaves first; 2 remain, cap 1 -> delete oldest remaining.
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, 1, COUNT_FLOOR_MS), [
			"pi-bash-eeee5555.log",
			"pi-bash-00000001.log",
		]);
	});

	it("does nothing at or under the count cap", () => {
		const entries = [entry("pi-bash-00000001.log", NOW - 2 * HOUR), entry("pi-bash-00000002.log", NOW - 2 * HOUR)];
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, 2, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, 5, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep([], NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
	});

	it("never returns non-candidate names, even when old", () => {
		const entries = [entry("keep.txt", NOW - 30 * DAY), entry("pi-bash-XYZ.log", NOW - 30 * DAY)];
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
	});

	it("skips hostile entries without throwing", () => {
		const entries = [
			null as never,
			42 as never,
			{ name: 42, mtimeMs: NOW - 30 * DAY } as never,
			{ name: "pi-bash-00000001.log", mtimeMs: "old" } as never,
			{ name: "pi-bash-00000002.log", mtimeMs: Number.NaN } as never,
			{ name: "pi-bash-00000003.log", mtimeMs: Number.POSITIVE_INFINITY } as never,
			{ name: "pi-bash-00000004.log" } as never,
			entry("pi-bash-00000005.log", NOW - 8 * DAY),
		];
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), [
			"pi-bash-00000005.log",
		]);
	});

	it("returns [] for hostile caps and hostile entry containers", () => {
		const good = [entry("pi-bash-00000001.log", NOW - 8 * DAY)];
		assert.deepEqual(planSweep(null as never, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(undefined as never, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep("entries" as never, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(good, NOW, -1, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(good, NOW, RETENTION_MAX_AGE_MS, -1, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(good, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, -1), []);
		assert.deepEqual(planSweep(good, NOW, "7d" as never, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(good, NOW, RETENTION_MAX_AGE_MS, Number.NaN, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(good, NOW, RETENTION_MAX_AGE_MS, 2.5, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(good, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, Number.NaN), []);
		assert.deepEqual(planSweep(good, "now" as never, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
		assert.deepEqual(planSweep(good, NOW, undefined as never, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), []);
	});

	it("honours zero caps as valid (age > 0 expires; count 0 empties floor-eligible)", () => {
		const aged1ms = entry("pi-bash-00000001.log", NOW - 1);
		const atNow = entry("pi-bash-00000002.log", NOW);
		assert.deepEqual(planSweep([aged1ms, atNow], NOW, 0, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), ["pi-bash-00000001.log"]);
		const old = entry("pi-bash-00000003.log", NOW - 2 * HOUR);
		const fresh = entry("pi-bash-00000004.log", NOW - 10 * 60 * 1000);
		assert.deepEqual(planSweep([old, fresh], NOW, RETENTION_MAX_AGE_MS, 0, COUNT_FLOOR_MS), ["pi-bash-00000003.log"]);
	});

	it("deduplicates repeated names", () => {
		const entries = [entry("pi-bash-00000001.log", NOW - 8 * DAY), entry("pi-bash-00000001.log", NOW - 9 * DAY)];
		assert.deepEqual(planSweep(entries, NOW, RETENTION_MAX_AGE_MS, RETENTION_MAX_COUNT, COUNT_FLOOR_MS), [
			"pi-bash-00000001.log",
		]);
	});

	it("does not mutate the input array", () => {
		const entries = [entry("pi-bash-00000002.log", NOW - 4 * HOUR), entry("pi-bash-00000001.log", NOW - 5 * HOUR)];
		const snapshot = entries.map((e) => ({ ...e }));
		planSweep(entries, NOW, RETENTION_MAX_AGE_MS, 1, COUNT_FLOOR_MS);
		assert.deepEqual(entries, snapshot);
	});
});
