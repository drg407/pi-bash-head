import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import extension from "../src/index.ts";

type Handler = (...args: never[]) => unknown;

function makePi() {
	const handlers = new Map<string, Handler>();
	const pi = {
		on: (event: string, handler: Handler) => {
			handlers.set(event, handler);
		},
	};
	extension(pi as never);
	return handlers;
}

async function makeFullOutput(lines: string[]): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "pi-bash-head-test-"));
	const path = join(dir, "pi-bash-0123456789abcdef.log");
	await writeFile(path, lines.join("\n") + "\n", "utf8");
	return path;
}

function bashEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: "tool_result",
		toolCallId: "call-1",
		toolName: "bash",
		input: { command: "seq 1 5000" },
		content: [{ type: "text", text: "3001\n3002\n3003" }],
		details: { truncation: { truncated: true }, fullOutputPath: undefined },
		isError: false,
		...overrides,
	};
}

const seqLines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

describe("tool_result handler", () => {
	it("registers tool_result and session_start handlers", () => {
		const handlers = makePi();
		assert.equal(typeof handlers.get("tool_result"), "function");
		assert.equal(typeof handlers.get("session_start"), "function");
	});

	it("skips non-bash tools", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 5));
		const result = await handlers.get("tool_result")!(
			bashEvent({ toolName: "read", details: { truncation: { truncated: true }, fullOutputPath: path } }) as never,
		);
		assert.equal(result, undefined);
	});

	it("skips nested calls with parentToolCallId set", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 5));
		const result = await handlers.get("tool_result")!(
			bashEvent({ parentToolCallId: "parent-1", details: { truncation: { truncated: true }, fullOutputPath: path } }) as never,
		);
		assert.equal(result, undefined);
	});

	it("skips when not truncated", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 5));
		for (const details of [
			{ truncation: { truncated: false }, fullOutputPath: path },
			{ fullOutputPath: path },
			undefined,
			null,
		]) {
			const result = await handlers.get("tool_result")!(bashEvent({ details }) as never);
			assert.equal(result, undefined, JSON.stringify(details));
		}
	});

	it("skips when there is no fullOutputPath string", async () => {
		const handlers = makePi();
		for (const details of [
			{ truncation: { truncated: true } },
			{ truncation: { truncated: true }, fullOutputPath: "" },
			{ truncation: { truncated: true }, fullOutputPath: 42 },
			{ truncation: { truncated: true }, fullOutputPath: null },
		]) {
			const result = await handlers.get("tool_result")!(bashEvent({ details }) as never);
			assert.equal(result, undefined, JSON.stringify(details));
		}
	});

	it("skips content that is not exactly one text block", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 5));
		const details = { truncation: { truncated: true }, fullOutputPath: path };
		for (const content of [
			[],
			[
				{ type: "text", text: "a" },
				{ type: "text", text: "b" },
			],
			[{ type: "image", data: "abc", mimeType: "image/png" }],
			[{ type: "text", text: 42 }],
			"not-an-array",
		]) {
			const result = await handlers.get("tool_result")!(bashEvent({ details, content }) as never);
			assert.equal(result, undefined, JSON.stringify(content));
		}
	});

	it("prepends the head, re-emits structuredContent and leaves details untouched", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 100));
		const details = { truncation: { truncated: true }, fullOutputPath: path };
		const detailsSnapshot = JSON.parse(JSON.stringify(details));
		const event = bashEvent({ details, structuredContent: { answer: 42 } });
		const result = (await handlers.get("tool_result")!(event as never)) as {
			content: { type: string; text: string }[];
			structuredContent: unknown;
		};
		assert.equal(result.content.length, 1);
		assert.equal(result.content[0].type, "text");
		const expectedHead = seqLines(1, 40).join("\n");
		assert.equal(
			result.content[0].text,
			`[head of full output — first 40 line(s) of ${path}:]\n${expectedHead}\n[head omitted above; tail below as before]\n3001\n3002\n3003`,
		);
		assert.deepEqual(result.structuredContent, { answer: 42 });
		assert.deepEqual(event.details, detailsSnapshot);
		assert.equal("details" in (result as Record<string, unknown>), false);
	});

	it("reports the actual head line count for short files", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 3));
		const result = (await handlers.get("tool_result")!(
			bashEvent({ details: { truncation: { truncated: true }, fullOutputPath: path } }) as never,
		)) as { content: { text: string }[] };
		assert.ok(result.content[0].text.startsWith(`[head of full output — first 3 line(s) of ${path}:]\n1\n2\n3\n`));
	});

	it("skips when the text already begins with the first head line", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 100));
		const result = await handlers.get("tool_result")!(
			bashEvent({
				details: { truncation: { truncated: true }, fullOutputPath: path },
				content: [{ type: "text", text: "1\n2\n3001" }],
			}) as never,
		);
		assert.equal(result, undefined);
	});

	it("skips when the text already carries a head preview (idempotent)", async () => {
		const handlers = makePi();
		const path = await makeFullOutput(seqLines(1, 100));
		const result = await handlers.get("tool_result")!(
			bashEvent({
				details: { truncation: { truncated: true }, fullOutputPath: path },
				content: [{ type: "text", text: `[head of full output — first 40 line(s) of ${path}:]\n1\n...` }],
			}) as never,
		);
		assert.equal(result, undefined);
	});

	it("returns undefined (fail-open) when the full output file is missing", async () => {
		const handlers = makePi();
		const dir = await mkdtemp(join(tmpdir(), "pi-bash-head-missing-"));
		const result = await handlers.get("tool_result")!(
			bashEvent({ details: { truncation: { truncated: true }, fullOutputPath: join(dir, "pi-bash-0000000000000000.log") } }) as never,
		);
		assert.equal(result, undefined);
	});

	it("returns undefined when the head is empty or has no complete line", async () => {
		const handlers = makePi();
		const dir = await mkdtemp(join(tmpdir(), "pi-bash-head-empty-"));
		const emptyPath = join(dir, "pi-bash-aaaaaaaaaaaaaaaa.log");
		await writeFile(emptyPath, "", "utf8");
		assert.equal(
			await handlers.get("tool_result")!(
				bashEvent({ details: { truncation: { truncated: true }, fullOutputPath: emptyPath } }) as never,
			),
			undefined,
		);
		const partialPath = join(dir, "pi-bash-bbbbbbbbbbbbbbbb.log");
		await writeFile(partialPath, "no-trailing-newline", "utf8");
		assert.equal(
			await handlers.get("tool_result")!(
				bashEvent({ details: { truncation: { truncated: true }, fullOutputPath: partialPath } }) as never,
			),
			undefined,
		);
	});

	it("never throws on hostile events", async () => {
		const handlers = makePi();
		for (const event of [null, undefined, 42, {}, { toolName: "bash" }, { toolName: "bash", details: "x", content: [] }]) {
			assert.equal(await handlers.get("tool_result")!(event as never), undefined, JSON.stringify(event));
		}
	});
});

describe("session_start handler", () => {
	it("is registered and resolves without throwing", async () => {
		const handlers = makePi();
		await assert.doesNotReject(handlers.get("session_start")! as () => Promise<unknown>);
	});
});
