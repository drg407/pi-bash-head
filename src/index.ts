/**
 * pi-bash-head — bash head preview + temp-output sweeper.
 *
 * Two handlers only:
 *
 *  1. `tool_result` (bash only): the built-in bash tool keeps only the
 *     tail of a truncated result in the model-visible text, but writes
 *     the full output to a `pi-bash-<hex>.log` temp file. This handler
 *     reads just the first HEAD_MAX_BYTES bytes of that file and
 *     prepends the first HEAD_LINES complete lines, re-emitting
 *     `structuredContent` unchanged so replacing `content` does not
 *     drop it. `details` is never patched.
 *  2. `session_start`: best-effort sweep of stale `pi-bash-*.log` /
 *     `pi-output-*.log` files in the OS temp directory (see ./sweep.ts).
 *
 * All pure logic lives in ./core.ts and the filesystem driver in
 * ./sweep.ts; this file is a thin adapter. Fail-open everywhere:
 * anything unexpected returns undefined / does nothing, never throws.
 */

import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { HEAD_LINES, HEAD_MAX_BYTES, buildHeadPreview, headFromBytes } from "./core.ts";
import { sweepTempOutputs } from "./sweep.ts";

const HEAD_PREVIEW_MARKER = "[head of full output";

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read only the first HEAD_MAX_BYTES bytes of `path`; null on any failure. */
async function readHeadBytes(path: string): Promise<Buffer | null> {
	let handle;
	try {
		handle = await open(path, "r");
		const buffer = Buffer.alloc(HEAD_MAX_BYTES);
		const { bytesRead } = await handle.read(buffer, 0, HEAD_MAX_BYTES, 0);
		return buffer.subarray(0, bytesRead);
	} catch {
		return null;
	} finally {
		if (handle) {
			try {
				await handle.close();
			} catch {
				/* best-effort close */
			}
		}
	}
}

export default function (pi: ExtensionAPI): void {
	pi.on("tool_result", async (event) => {
		try {
			if (!isRecord(event)) return undefined;
			if (event.toolName !== "bash") return undefined;
			// Nested calls consume structuredContent, not the text head.
			if (event.parentToolCallId !== undefined && event.parentToolCallId !== null) return undefined;

			const details = event.details;
			if (!isRecord(details)) return undefined;
			const truncation = details.truncation;
			if (!isRecord(truncation) || truncation.truncated !== true) return undefined;
			const fullOutputPath = details.fullOutputPath;
			if (typeof fullOutputPath !== "string" || fullOutputPath.length === 0) return undefined;

			const content = event.content;
			if (!Array.isArray(content) || content.length !== 1) return undefined;
			const block = content[0];
			if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") return undefined;
			const originalText = block.text;

			const bytes = await readHeadBytes(fullOutputPath);
			if (bytes === null) return undefined;
			const head = headFromBytes(bytes, HEAD_LINES, HEAD_MAX_BYTES);
			if (head.length === 0) return undefined;

			// Idempotency: already showing the head, or already carrying a preview.
			const firstHeadLine = head.split("\n")[0];
			if (firstHeadLine !== undefined && firstHeadLine.length > 0 && originalText.startsWith(firstHeadLine)) {
				return undefined;
			}
			if (originalText.startsWith(HEAD_PREVIEW_MARKER)) return undefined;

			return {
				content: [
					{
						type: "text" as const,
						text: buildHeadPreview(head, originalText, fullOutputPath, head.split("\n").length),
					},
				],
				structuredContent: event.structuredContent,
			};
		} catch {
			return undefined;
		}
	});

	pi.on("session_start", async () => {
		try {
			await sweepTempOutputs(tmpdir());
		} catch {
			/* best-effort sweeper: never surface a failure */
		}
	});
}
