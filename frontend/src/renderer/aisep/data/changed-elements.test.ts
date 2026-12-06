// branchChanges / changedElementsView on answers recorded from the S7 server (mcp-client.integration.test.ts).
import { describe, expect, it } from "vitest";
import { branchChanges, changedElementsView } from "./changed-elements";
import { AisepToolError, type AisepModelClient, type DiffInput, type DiffResult } from "./client";
import { fixtureClient } from "./fixture-client";
import diffRefFallback from "./fixtures/diff-ref-fallback.json";
import diffWtDirty from "./fixtures/diff-wt-dirty.json";
import unlistable from "./fixtures/error-parse-failed-unlistable.json";
import unlistableFile from "./fixtures/error-parse-failed-unlistable-file.json";
import unlistableUntracked from "./fixtures/error-parse-failed-unlistable-untracked.json";
import refNotFound from "./fixtures/error-ref-not-found.json";
import worktreeNotFound from "./fixtures/error-worktree-not-found.json";

type Envelope = { code: string; message: string; hint?: string; retryable: boolean; details?: Record<string, unknown> };
const toolError = (e: Envelope) => new AisepToolError(e.code, e.message, e.retryable, e.hint, e.details);

function diffClient(answer: (input: DiffInput) => DiffResult | Error): { client: AisepModelClient; calls: DiffInput[] } {
	const calls: DiffInput[] = [];
	const client = Object.assign(Object.create(fixtureClient) as AisepModelClient, {
		diff: async (input: DiffInput) => {
			calls.push(input);
			const result = answer(input);
			if (result instanceof Error) throw result;
			return result;
		},
	});
	return { client, calls };
}

describe("branchChanges", () => {
	it("asks for the worktree (summary) first", async () => {
		const { client, calls } = diffClient(() => diffWtDirty as DiffResult);
		const { result, viaRef } = await branchChanges(client, "feat/edit");
		expect(calls).toEqual([{ head: { worktree: "feat/edit" }, detail: "summary" }]);
		expect(viaRef).toBe(false);
		expect(result.changedElementCount).toBe(2);
	});

	it("falls back to the Git ref on WORKTREE_NOT_FOUND and PATH_OUTSIDE_ROOT", async () => {
		for (const code of ["WORKTREE_NOT_FOUND", "PATH_OUTSIDE_ROOT"]) {
			const { client, calls } = diffClient((input) =>
				typeof input.head === "string"
					? (diffRefFallback as DiffResult)
					: toolError({ ...(worktreeNotFound as Envelope), code }),
			);
			const { viaRef, result } = await branchChanges(client, "feat/gone");
			expect(calls.map((c) => c.head), code).toEqual([{ worktree: "feat/gone" }, "feat/gone"]);
			expect(viaRef).toBe(true);
			expect(result.changedElementCount).toBe(1);
		}
	});

	it("does not fall back on other errors", async () => {
		const { client, calls } = diffClient(() => toolError(refNotFound as Envelope));
		await expect(branchChanges(client, "x")).rejects.toMatchObject({ code: "REF_NOT_FOUND" });
		expect(calls).toHaveLength(1);
	});
});

describe("changedElementsView (§5.8 error table)", () => {
	it.each([
		["REF_NOT_FOUND", "branchNotInRepo"],
		["WORKTREE_NOT_FOUND", "branchNotInRepo"],
		["NO_MERGE_BASE", "cannotCompare"],
		["AMBIGUOUS_MERGE_BASE", "cannotCompare"],
		["DIFF_PARSE_FAILED", "parseFailed"],
		["DIFF_BNODE_UNSUPPORTED", "parseFailed"],
		["PARSE_FAILED", "parseFailed"],
		["INTERNAL", "unavailable"],
	])("%s -> %s", (code, kind) => {
		expect(changedElementsView(undefined, new AisepToolError(code, code, false)).kind).toBe(kind);
	});

	// Recorded from aisep (cacf7a3) model_diff {worktree} on a worktree whose models/workbench/governance/ is mode 000
	// (tracked files inside), one whose models/procurement/drafts/ is mode 0311 (only an untracked new file inside), and
	// one whose models/workbench/governance/ is mode 0600 (readable, not searchable): then the first tracked file inside is
	// named, not the directory.
	it.each([
		["000", unlistable, "models/workbench/governance/"],
		["0311", unlistableUntracked, "models/procurement/drafts/"],
		["0600", unlistableFile, "models/workbench/governance/approval-20261121092130-architecture-5de8370.ttl"],
	])("PARSE_FAILED unlistable (%s) -> unlistable, naming the path", (_, envelope, file) => {
		expect(changedElementsView(undefined, toolError(envelope as Envelope))).toEqual({ kind: "unlistable", file });
		// It replaces a count shown before, as any error other than WORKTREE_CHANGED does.
		expect(changedElementsView({ result: diffWtDirty as DiffResult, viaRef: false }, toolError(envelope as Envelope))).toEqual({ kind: "unlistable", file });
	});

	it("takes only PARSE_FAILED's unlistable reason, with a file, as unlistable", () => {
		const details = (unlistable as Envelope).details ?? {};
		const view = (code: string, d: Record<string, unknown>) => changedElementsView(undefined, new AisepToolError(code, "m", false, undefined, d)).kind;
		expect(view("PARSE_FAILED", { ...details, reason: "other" })).toBe("parseFailed");
		expect(view("PARSE_FAILED", { file: details.file, error: "unlistable" })).toBe("parseFailed");
		expect(view("PARSE_FAILED", { ...details, file: undefined })).toBe("parseFailed");
		expect(view("PARSE_FAILED", { ...details, file: 42 })).toBe("parseFailed");
		expect(view("INTERNAL", details)).toBe("unavailable");
		// Only a tool error: another error that happens to carry the same fields is not the server's answer.
		expect(changedElementsView(undefined, Object.assign(new Error("m"), { code: "PARSE_FAILED", details })).kind).toBe("unavailable");
	});

	it("shows the error, not the last count, when a later refetch fails otherwise", () => {
		const last = { result: diffWtDirty as DiffResult, viaRef: false };
		expect(changedElementsView(last, toolError(refNotFound as Envelope)).kind).toBe("branchNotInRepo");
		expect(changedElementsView(last, new Error("socket hang up")).kind).toBe("unavailable");
		expect(changedElementsView(last, null)).toMatchObject({ kind: "count", count: 2 });
	});

	it("keeps the last count when a refetch fails (WORKTREE_CHANGED)", () => {
		const view = changedElementsView({ result: diffWtDirty as DiffResult, viaRef: false }, new AisepToolError("WORKTREE_CHANGED", "", true));
		expect(view).toMatchObject({ kind: "count", count: 2, dirty: true });
	});
});
