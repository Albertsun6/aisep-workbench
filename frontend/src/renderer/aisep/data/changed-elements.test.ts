// branchChanges / changedElementsView on answers recorded from the S7 server (mcp-client.integration.test.ts).
import { describe, expect, it } from "vitest";
import { branchChanges, changedElementsView } from "./changed-elements";
import { AisepToolError, type AisepModelClient, type DiffInput, type DiffResult } from "./client";
import { fixtureClient } from "./fixture-client";
import diffRefFallback from "./fixtures/diff-ref-fallback.json";
import diffWtDirty from "./fixtures/diff-wt-dirty.json";
import unlistable from "./fixtures/error-parse-failed-unlistable.json";
import unlistableEloop from "./fixtures/error-parse-failed-unlistable-eloop.json";
import unlistableEmfile from "./fixtures/error-parse-failed-unlistable-emfile.json";
import unlistableExclude from "./fixtures/error-parse-failed-unlistable-exclude.json";
import unlistableExcludesFile from "./fixtures/error-parse-failed-unlistable-excludesfile.json";
import unlistableFile from "./fixtures/error-parse-failed-unlistable-file.json";
import unlistableGitignore from "./fixtures/error-parse-failed-unlistable-gitignore.json";
import unlistableGlobal from "./fixtures/error-parse-failed-unlistable-global.json";
import unlistableUnknown from "./fixtures/error-parse-failed-unlistable-unknown.json";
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

	// Recorded from aisep model_diff {worktree} at 94954cc (details carry source; model_gate {repo} gave the same error),
	// one worktree each: models/workbench/governance/ mode 000 (tracked files inside); models/procurement/drafts/ mode 0311
	// (only an untracked new file inside); governance/ mode 0600 (readable, not searchable: its first tracked file is
	// named); governance/ replaced by a symlink to itself (ELOOP on that file); models/procurement/.gitignore mode 000
	// with an untracked file it ignores (a rule file); 40 levels of models/d/ under ulimit -n 16 (git 2.54.0 names a
	// .gitignore first); governance/ mode 000 with git's "Permission denied" reworded (error "unknown"); .git/info/exclude
	// mode 000 (an absolute path in a linked worktree, the local prefix replaced by /home/me/repo); the default global
	// ignore file mode 000 under a temporary HOME (replaced by /home/me); a relative core.excludesFile models/rules.txt
	// mode 000 (a rule file under models/ not named .gitignore: told a path from its shape alone).
	it.each([
		["000", unlistable, "models/workbench/governance/", false, "permission"],
		["0311", unlistableUntracked, "models/procurement/drafts/", false, "permission"],
		["0600", unlistableFile, "models/workbench/governance/approval-20261121092130-architecture-5de8370.ttl", false, "permission"],
		["ELOOP", unlistableEloop, "models/workbench/governance/approval-20261121092130-architecture-5de8370.ttl", false, "symlink"],
		[".gitignore 000", unlistableGitignore, "models/procurement/.gitignore", true, "permission"],
		["EMFILE", unlistableEmfile, "models/d/d/d/d/d/d/d/d/d/d/d/d/.gitignore", true, "processFiles"],
		["unknown", unlistableUnknown, "models/workbench/governance/", false, "other"],
		["info/exclude 000", unlistableExclude, "/home/me/repo/.git/info/exclude", true, "permission"],
		["global ignore 000", unlistableGlobal, "/home/me/.config/git/ignore", true, "permission"],
		["core.excludesFile models/rules.txt 000", unlistableExcludesFile, "models/rules.txt", true, "permission"],
	])("PARSE_FAILED unlistable (%s) -> unlistable, naming the path, whether it is a rule file, and the remedy", (_, envelope, file, ruleFile, remedy) => {
		const expected = { kind: "unlistable", file, ruleFile, remedy };
		expect(changedElementsView(undefined, toolError(envelope as Envelope))).toEqual(expected);
		// It replaces a count shown before, as any error other than WORKTREE_CHANGED does.
		expect(changedElementsView({ result: diffWtDirty as DiffResult, viaRef: false }, toolError(envelope as Envelope))).toEqual(expected);
	});

	// aisep gitio._REMEDY: EACCES / EPERM, ELOOP, EMFILE, ENFILE, ENOENT / ENOTDIR; any other errno name, "unknown" or an
	// exception class name takes the default, and so does anything that is not an own key of the table or not a string
	// (Object.hasOwn would turn ["EACCES"] into the key "EACCES").
	it.each([
		["EACCES", "permission"], ["EPERM", "permission"], ["ELOOP", "symlink"], ["EMFILE", "processFiles"],
		["ENFILE", "systemFiles"], ["ENOENT", "changed"], ["ENOTDIR", "changed"],
		["EIO", "other"], ["unknown", "other"], ["OSError", "other"], ["eacces", "other"], ["toString", "other"],
		["constructor", "other"], [undefined, "other"], [13, "other"], [["EACCES"], "other"],
	])("details.error %s -> remedy %s", (error, remedy) => {
		const view = changedElementsView(undefined, new AisepToolError("PARSE_FAILED", "m", false, undefined,
			{ file: "models/a/", reason: "unlistable", error }));
		expect(view).toEqual({ kind: "unlistable", file: "models/a/", ruleFile: false, remedy });
	});

	// Without details.source (an aisep older than 94954cc): told from file's shape, a .gitignore anywhere, or a path
	// outside models/ (git walks only models/, lstat sees only files under it).
	it.each([
		["models/a/", false], ["models/p/views/v.ttl", false], ["models/a", false], ["models/.gitignore/", false],
		["models/a.gitignore", false], ["models/p/.gitignore", true], [".gitignore", true], [".git/info/exclude", true],
		[".git/info/sparse-checkout", true], ["/h/.config/git/ignore", true], ["modelsx/a/", true],
	])("file %s -> rule file %s", (file, ruleFile) => {
		const view = changedElementsView(undefined, new AisepToolError("PARSE_FAILED", "m", false, undefined,
			{ file, reason: "unlistable", error: "EACCES" }));
		expect(view).toEqual({ kind: "unlistable", file, ruleFile, remedy: "permission" });
	});

	// details.source is aisep's own judgement (the prefix of git's first refusing warning) and wins over file's shape:
	// each value is given with a file whose shape says the opposite. Measured by aisep #275: models/rules.txt (a relative
	// core.excludesFile under models/), models/a (a rule file whose path holds a newline, cut before it when git's
	// wording is not recognised), models/procurement/x/.gitignore (a directory named "x/.gitignore\nb" cut at the
	// newline) and the directory path running on to a later line (git's output made up by a wrapper there). Made up
	// here: models/a/ with "rule-file", /h/.gitignore/ with "directory", and both "path" ones (lstat lists only .ttl
	// files, under models/).
	it.each([
		["models/rules.txt", "rule-file", true], ["models/a", "rule-file", true], ["models/a/", "rule-file", true],
		["models/procurement/x/.gitignore", "directory", false], ["models/m/': Zugriff verweigert\nx/.gitignore", "directory", false],
		["/h/.gitignore/", "directory", false], ["models/p/.gitignore", "path", false], ["../x.ttl", "path", false],
	])("file %s with source %s -> rule file %s", (file, source, ruleFile) => {
		const view = changedElementsView(undefined, new AisepToolError("PARSE_FAILED", "m", false, undefined,
			{ file, reason: "unlistable", error: "EACCES", source }));
		expect(view).toEqual({ kind: "unlistable", file, ruleFile, remedy: "permission" });
	});

	// Any other source (not one of the three strings, or not a string at all) is not trusted: file's shape decides, as
	// without one. Each with a file of either shape.
	it.each([
		["Rule-File"], ["rules"], ["rule_file"], [""], ["directory "], [["rule-file"]], [["path"]], [null], [1], [true],
		[{ toString: () => "rule-file" }],
	])("source %j -> told from file's shape", (source) => {
		for (const [file, ruleFile] of [["models/rules.txt", false], ["models/p/.gitignore", true], ["/h/.config/git/ignore", true], ["models/a/", false]] as const) {
			const view = changedElementsView(undefined, new AisepToolError("PARSE_FAILED", "m", false, undefined,
				{ file, reason: "unlistable", error: "EACCES", source }));
			expect(view, file).toEqual({ kind: "unlistable", file, ruleFile, remedy: "permission" });
		}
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
