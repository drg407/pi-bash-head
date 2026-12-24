/**
 * pi-bash-head — filesystem driver for the temp-output sweeper.
 *
 * No pi imports. Scans one directory non-recursively, considers only
 * regular files whose bare name matches the candidate patterns in
 * ./core.ts, and deletes the names chosen by the pure `planSweep`.
 * Best-effort throughout: any filesystem failure is skipped and the
 * function never throws.
 */

import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
	COUNT_FLOOR_MS,
	RETENTION_MAX_AGE_MS,
	RETENTION_MAX_COUNT,
	isSweepCandidate,
	planSweep,
	type SweepEntry,
} from "./core.ts";

export interface SweepOptions {
	/** Reference time in ms since the epoch. Defaults to Date.now(). */
	nowMs?: number;
	maxAgeMs?: number;
	maxCount?: number;
	countFloorMs?: number;
}

/**
 * Delete stale candidate temp-output logs in `dir` and return the names
 * actually deleted. Defaults are the retention constants in ./core.ts.
 */
export async function sweepTempOutputs(dir: string, options: SweepOptions = {}): Promise<string[]> {
	try {
		if (typeof dir !== "string" || dir.length === 0) return [];
		const nowMs = options?.nowMs ?? Date.now();
		const maxAgeMs = options?.maxAgeMs ?? RETENTION_MAX_AGE_MS;
		const maxCount = options?.maxCount ?? RETENTION_MAX_COUNT;
		const countFloorMs = options?.countFloorMs ?? COUNT_FLOOR_MS;

		const entries: SweepEntry[] = [];
		for (const name of await readdir(dir)) {
			if (!isSweepCandidate(name)) continue;
			try {
				const info = await lstat(join(dir, name));
				if (!info.isFile()) continue;
				entries.push({ name, mtimeMs: info.mtimeMs });
			} catch {
				// Vanished or unreadable between listing and lstat: skip it.
			}
		}

		const deleted: string[] = [];
		for (const name of planSweep(entries, nowMs, maxAgeMs, maxCount, countFloorMs)) {
			try {
				await unlink(join(dir, name));
				deleted.push(name);
			} catch {
				// Already gone or not deletable: best-effort, keep going.
			}
		}
		return deleted;
	} catch {
		return [];
	}
}
