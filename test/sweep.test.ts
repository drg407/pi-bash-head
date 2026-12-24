import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { sweepTempOutputs } from "../src/sweep.ts";

const NOW = 1_000_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function seed(dir: string, name: string, mtimeMs: number, isDir = false): Promise<void> {
	const path = join(dir, name);
	if (isDir) {
		await mkdir(path);
	} else {
		await writeFile(path, "x", "utf8");
	}
	const when = new Date(mtimeMs);
	await utimes(path, when, when);
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

describe("sweepTempOutputs", () => {
	it("deletes only age-expired candidates, leaving other names, fresh files and directories", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-bash-head-sweep-"));
		await seed(dir, "pi-bash-aaaa1111aaaa1111.log", NOW - 8 * DAY);
		await seed(dir, "pi-output-bbbb2222bbbb2222.log", NOW - 8 * DAY);
		await seed(dir, "keep.txt", NOW - 30 * DAY);
		await seed(dir, "pi-bash-XYZ.log", NOW - 30 * DAY);
		await seed(dir, "pi-bash-cccc3333cccc3333.log", NOW, true);
		await seed(dir, "pi-bash-dddd4444dddd4444.log", NOW - HOUR);

		const deleted = await sweepTempOutputs(dir, { nowMs: NOW });

		assert.deepEqual(
			[...deleted].sort(),
			["pi-bash-aaaa1111aaaa1111.log", "pi-output-bbbb2222bbbb2222.log"].sort(),
		);
		assert.equal(await exists(join(dir, "pi-bash-aaaa1111aaaa1111.log")), false);
		assert.equal(await exists(join(dir, "pi-output-bbbb2222bbbb2222.log")), false);
		assert.equal(await exists(join(dir, "keep.txt")), true);
		assert.equal(await exists(join(dir, "pi-bash-XYZ.log")), true);
		assert.equal(await exists(join(dir, "pi-bash-cccc3333cccc3333.log")), true);
		assert.equal(await exists(join(dir, "pi-bash-dddd4444dddd4444.log")), true);
	});

	it("enforces a lowered count cap oldest-first but never deletes fresh files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-bash-head-sweep-count-"));
		await seed(dir, "pi-bash-0000000000000001.log", NOW - 5 * HOUR);
		await seed(dir, "pi-bash-0000000000000002.log", NOW - 4 * HOUR);
		await seed(dir, "pi-bash-0000000000000003.log", NOW - 3 * HOUR);
		await seed(dir, "pi-bash-0000000000000004.log", NOW - 2 * HOUR);
		await seed(dir, "pi-bash-0000000000000005.log", NOW - 10 * 60 * 1000);

		const deleted = await sweepTempOutputs(dir, {
			nowMs: NOW,
			maxAgeMs: 30 * DAY,
			maxCount: 2,
			countFloorMs: HOUR,
		});

		assert.deepEqual(deleted, [
			"pi-bash-0000000000000001.log",
			"pi-bash-0000000000000002.log",
			"pi-bash-0000000000000003.log",
		]);
		assert.equal(await exists(join(dir, "pi-bash-0000000000000004.log")), true);
		assert.equal(await exists(join(dir, "pi-bash-0000000000000005.log")), true);
	});

	it("preserves candidate-named symlinks to a file and to a directory while deleting a real candidate file", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-bash-head-sweep-symlink-"));
		// Real candidate file: old enough to expire.
		await seed(dir, "pi-bash-aaaa1111aaaa1111.log", NOW - 8 * DAY);
		// Targets are also old, so a stat()-following sweep would treat
		// the file symlink as an expired regular file and unlink it.
		const targetFile = join(dir, "target-file.txt");
		await writeFile(targetFile, "x", "utf8");
		await utimes(targetFile, new Date(NOW - 8 * DAY), new Date(NOW - 8 * DAY));
		const targetDir = join(dir, "target-dir");
		await mkdir(targetDir);
		await utimes(targetDir, new Date(NOW - 8 * DAY), new Date(NOW - 8 * DAY));
		const fileLink = "pi-bash-eeee5555eeee5555.log";
		const dirLink = "pi-output-ffff6666ffff6666.log";
		await symlink(targetFile, join(dir, fileLink));
		await symlink(targetDir, join(dir, dirLink));

		const deleted = await sweepTempOutputs(dir, { nowMs: NOW });

		assert.deepEqual(deleted, ["pi-bash-aaaa1111aaaa1111.log"]);
		assert.equal(await exists(join(dir, "pi-bash-aaaa1111aaaa1111.log")), false);
		assert.equal((await lstat(join(dir, fileLink))).isSymbolicLink(), true);
		assert.equal((await lstat(join(dir, dirLink))).isSymbolicLink(), true);
		assert.equal(await exists(targetFile), true);
		assert.equal(await exists(targetDir), true);
	});

	it("returns [] without throwing for a missing or hostile directory", async () => {
		assert.deepEqual(await sweepTempOutputs(join(tmpdir(), "pi-bash-head-does-not-exist-xyz"), { nowMs: NOW }), []);
		assert.deepEqual(await sweepTempOutputs("", { nowMs: NOW }), []);
		assert.deepEqual(await sweepTempOutputs(null as never, { nowMs: NOW }), []);
	});
});
