import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { APP_LOCALES, appI18n } from "../i18n";
import { AisepErrorText } from "./AisepApprovalProgress";
import { AisepToolError } from "./data/client";
import unlistable from "./data/fixtures/error-parse-failed-unlistable.json";
import unlistableEloop from "./data/fixtures/error-parse-failed-unlistable-eloop.json";
import unlistableEmfile from "./data/fixtures/error-parse-failed-unlistable-emfile.json";
import unlistableExclude from "./data/fixtures/error-parse-failed-unlistable-exclude.json";
import unlistableExcludesFile from "./data/fixtures/error-parse-failed-unlistable-excludesfile.json";
import unlistableFile from "./data/fixtures/error-parse-failed-unlistable-file.json";
import unlistableGitignore from "./data/fixtures/error-parse-failed-unlistable-gitignore.json";
import unlistableGlobal from "./data/fixtures/error-parse-failed-unlistable-global.json";
import unlistableUnknown from "./data/fixtures/error-parse-failed-unlistable-unknown.json";
import unlistableUntracked from "./data/fixtures/error-parse-failed-unlistable-untracked.json";
import { McpProtocolError } from "./data/mcp-client";
import { aisepCatalogs, aisepFixedT, type AisepMessageKey } from "./i18n";

// aisep/errors.py CODES (docs/mcp-interface.md §7.2), then the codes the client makes itself.
const SERVER_CODES = `
INVALID_ARGUMENT UNKNOWN_TYPE ABSTRACT_TYPE INVALID_DATETIME ACTIVITY_TIME_ORDER GATE_UNKNOWN
MODULES_NOT_IN_REF PATH_OUTSIDE_ROOT NOT_A_GIT_REPO NOT_A_WORKTREE MODEL_NOT_FOUND ELEMENT_NOT_FOUND REF_NOT_FOUND
BRANCH_NOT_CHECKED_OUT WORKTREE_NOT_FOUND
PLAN_STALE PLAN_REQUIRED PRECONDITION_FAILED STALE_BASE WRITE_REJECTED REFERENCED CASCADE_REQUIRED PROTECTED_RESOURCE IRI_EXISTS MODEL_INVALID GATE_FAILED
APPROVER_NOT_ALLOWED AGENT_NOT_ALLOWED STALE_HEAD
NO_MERGE_BASE AMBIGUOUS_MERGE_BASE DETACHED_HEAD DIRTY_WORKTREE COMMIT_FAILED
LOCKED CONFLICT WORKTREE_CHANGED
PARSE_FAILED EDIT_UNSAFE DIFF_PARSE_FAILED DIFF_BNODE_UNSUPPORTED QUERY_FAILED QUERY_NOT_READONLY QUERY_TIMEOUT
RENDERER_UNAVAILABLE
INTERNAL`.trim().split(/\s+/);
const CLIENT_CODES = [
	"RESULT_TRUNCATED", "UNEXPECTED_RESULT_KIND", "UNEXPECTED_VALUE", "INVALID_IRI", "NO_FIXTURE", "READ_ONLY_FIXTURE", "AO_UNREACHABLE",
];
const PROTOCOL_CODES = ["TIMEOUT", "NO_RESPONSE", "UNKNOWN_TOOL", "RPC_ERROR", "HTTP_ERROR", "BAD_RESPONSE"];

/** What the page shows for the error: its own text, then the original words. */
function shown(error: unknown): [string, string] {
	const { container, unmount } = render(<AisepErrorText k="gate.error" error={error} />);
	const texts: [string, string] = [container.firstChild?.textContent ?? "", container.lastElementChild?.textContent ?? ""];
	unmount();
	return texts;
}

afterEach(async () => {
	cleanup();
	await appI18n.changeLanguage("en");
});

describe("AISEP error text", () => {
	it("has its own text for every code, and no text for a code nothing raises", () => {
		const keys = Object.keys(aisepCatalogs.en).filter((key) => key.startsWith("error.code."));
		const codes = [...SERVER_CODES, ...CLIENT_CODES, ...PROTOCOL_CODES];
		expect(keys.sort()).toEqual(codes.map((code) => `error.code.${code}`).sort());
		for (const locale of APP_LOCALES.filter((l) => l !== "en")) {
			for (const key of keys as AisepMessageKey[]) {
				expect(aisepCatalogs[locale][key], `${locale} ${key}`).not.toBe(aisepCatalogs.en[key]);
			}
		}
	});

	it("says what a server error means in the app's language and keeps the original words, with the hint, as the detail", async () => {
		await appI18n.changeLanguage("de");
		const error = new AisepToolError("REF_NOT_FOUND", "ref nope does not exist", false, "push it first");
		render(<p role="alert"><AisepErrorText k="gate.error" error={error} /></p>);
		const de = aisepCatalogs.de;
		const alert = screen.getByRole("alert");
		expect(alert.firstChild?.textContent).toBe(`Laden fehlgeschlagen: ${de["error.code.REF_NOT_FOUND"]}`);
		expect(alert.lastElementChild?.textContent).toBe("Details: ref nope does not exist (push it first)");
		// The brackets and the colon are the language's own.
		cleanup();
		await appI18n.changeLanguage("zh-CN");
		expect(shown(error)[1]).toBe("详情：ref nope does not exist（push it first）");
	});

	it.each([
		["TIMEOUT", new McpProtocolError("m: timed out after 5 ms", 0, undefined, true)],
		["NO_RESPONSE", new McpProtocolError("m: no response", 0)],
		["UNKNOWN_TOOL", new McpProtocolError("m: Unknown tool: m", 200, -32602)],
		["RPC_ERROR", new McpProtocolError("m: Invalid params", 200, -32602)],
		["HTTP_ERROR", new McpProtocolError("m: HTTP 502: bad gateway", 502)],
		["BAD_RESPONSE", new McpProtocolError("m: HTTP 200: no structuredContent", 200)],
	])("maps a protocol error to %s", async (code, error) => {
		await appI18n.changeLanguage("zh-CN");
		expect(error.code).toBe(code);
		const t = aisepFixedT(appI18n, "zh-CN");
		expect(shown(error)[0]).toBe(t("gate.error", { message: t(`error.code.${code}` as AisepMessageKey, { status: error.status }) }));
	});

	// aisep #270: PARSE_FAILED with details.reason "unlistable", recorded from model_diff / model_gate (data/changed-elements.test.ts
	// says how each was made). The page names the path, a rule file in its own words, and gives the remedy for
	// details.error (aisep gitio._REMEDY's groups).
	it.each([
		["000", unlistable,
			"无法加载：models/workbench/governance/ 进不去、读不了或判断不了在不在，工作区的模型文件不完整，没有往下算；检查它和上级目录的权限，恢复后重试。"],
		["0311", unlistableUntracked,
			"无法加载：models/procurement/drafts/ 进不去、读不了或判断不了在不在，工作区的模型文件不完整，没有往下算；检查它和上级目录的权限，恢复后重试。"],
		["0600", unlistableFile,
			"无法加载：models/workbench/governance/approval-20261121092130-architecture-5de8370.ttl 进不去、读不了或判断不了在不在，工作区的模型文件不完整，没有往下算；检查它和上级目录的权限，恢复后重试。"],
		["ELOOP", unlistableEloop,
			"无法加载：models/workbench/governance/approval-20261121092130-architecture-5de8370.ttl 进不去、读不了或判断不了在不在，工作区的模型文件不完整，没有往下算；路径上的符号链接绕成了环或层数过多：去掉环或减少链接层数后重试。"],
		[".gitignore 000", unlistableGitignore,
			"无法加载：models/procurement/.gitignore 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；检查它和上级目录的权限，恢复后重试。"],
		["EMFILE", unlistableEmfile,
			"无法加载：models/d/d/d/d/d/d/d/d/d/d/d/d/.gitignore 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；模型服务打开的文件数到了上限：调高它的打开文件数上限（如 ulimit -n）后重试。"],
		["unknown", unlistableUnknown,
			"无法加载：models/workbench/governance/ 进不去、读不了或判断不了在不在，工作区的模型文件不完整，没有往下算；检查这个路径后重试。"],
		["info/exclude 000", unlistableExclude,
			"无法加载：/home/me/repo/.git/info/exclude 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；检查它和上级目录的权限，恢复后重试。"],
		["global ignore 000", unlistableGlobal,
			"无法加载：/home/me/.config/git/ignore 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；检查它和上级目录的权限，恢复后重试。"],
		// details.source "rule-file": file's shape alone (under models/, not a .gitignore) would have said a path.
		["core.excludesFile models/rules.txt 000", unlistableExcludesFile,
			"无法加载：models/rules.txt 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；检查它和上级目录的权限，恢复后重试。"],
	])("names the path that cannot be listed (%s) and gives the remedy for its error", async (_, envelope, line) => {
		await appI18n.changeLanguage("zh-CN");
		const error = new AisepToolError(envelope.code, envelope.message, envelope.retryable, undefined, envelope.details);
		expect(shown(error)).toEqual([line, `详情：${envelope.message}`]);
	});

	// The errors no recording above has, and the default: any other errno name, "unknown", an exception class name.
	it.each([
		["EPERM", "检查它和上级目录的权限，恢复后重试。"],
		["ENFILE", "整机打开的文件数到了上限：关掉别的程序或调高系统上限后重试。"],
		["ENOENT", "列的过程中它被删掉或换成了别的：等改动停下后重试。"],
		["ENOTDIR", "列的过程中它被删掉或换成了别的：等改动停下后重试。"],
		["EIO", "检查这个路径后重试。"],
		["unknown", "检查这个路径后重试。"],
		["PermissionError", "检查这个路径后重试。"],
		["toString", "检查这个路径后重试。"],
	])("gives the remedy for details.error %s", async (error, remedy) => {
		await appI18n.changeLanguage("zh-CN");
		const details = { file: "models/a/", reason: "unlistable", error };
		expect(shown(new AisepToolError("PARSE_FAILED", "m", false, undefined, details))[0]).toBe(
			`无法加载：models/a/ 进不去、读不了或判断不了在不在，工作区的模型文件不完整，没有往下算；${remedy}`,
		);
	});

	// ELOOP on a rule file (none recorded): git 2.54.0 does not follow a symbolic link at a .gitignore it reads as directory
	// rules while listing models/ (the root's, models/'s, those of the directories it walks below), so even one to a
	// regular file gives ELOOP there; it does follow one at info/exclude and at a core.excludesFile it does not also read
	// so (no warning for one to a regular file; ELOOP for a loop or a chain past the system's limit). A file named
	// .gitignore that is not an absolute path is told it may itself be the symbolic link; any other file is not.
	it.each([
		["models/p/.gitignore", "models/p/.gitignore 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；路径上的符号链接绕成了环或层数过多，或这个 .gitignore 本身是符号链接（git 不跟随）：去掉环、减少链接层数或换成普通文件后重试。"],
		[".gitignore", ".gitignore 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；路径上的符号链接绕成了环或层数过多，或这个 .gitignore 本身是符号链接（git 不跟随）：去掉环、减少链接层数或换成普通文件后重试。"],
		[".git/info/exclude", ".git/info/exclude 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；路径上的符号链接绕成了环或层数过多：去掉环或减少链接层数后重试。"],
		["/h/.gitignore", "/h/.gitignore 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列，工作区的模型文件不完整，没有往下算；路径上的符号链接绕成了环或层数过多：去掉环或减少链接层数后重试。"],
		["models/.gitignore/", "models/.gitignore/ 进不去、读不了或判断不了在不在，工作区的模型文件不完整，没有往下算；路径上的符号链接绕成了环或层数过多：去掉环或减少链接层数后重试。"],
	])("gives the symlink remedy for ELOOP on %s", async (file, line) => {
		await appI18n.changeLanguage("zh-CN");
		const details = { file, reason: "unlistable", error: "ELOOP" };
		expect(shown(new AisepToolError("PARSE_FAILED", "m", false, undefined, details))[0]).toBe(`无法加载：${line}`);
	});

	// details.source picks the first half (rule file or path) and nothing else: the symlink remedy still follows file's
	// shape alone, the same with every source as without one. A directory whose name holds a newline right after
	// "/.gitignore" (source "directory", file cut there) is told the path sentence but still the ".gitignore is itself a
	// symbolic link" remedy (#54's limit 2, which source cannot tell).
	it.each([
		["models/p/.gitignore", "rule-file", true, true], ["models/p/.gitignore", "directory", false, true],
		["models/p/.gitignore", "path", false, true], [".git/info/exclude", "rule-file", true, false],
		["models/a/", "directory", false, false], ["models/a/", "rule-file", true, false],
		["/h/.gitignore", "rule-file", true, false], ["models/v.ttl", "path", false, false],
	])("ELOOP on %s with source %s: rule file %s, .gitignore remedy %s", async (file, source, ruleFile, gitignore) => {
		await appI18n.changeLanguage("zh-CN");
		const line = (details: Record<string, unknown>) => shown(new AisepToolError("PARSE_FAILED", "m", false, undefined, details))[0];
		const remedy = gitignore
			? "路径上的符号链接绕成了环或层数过多，或这个 .gitignore 本身是符号链接（git 不跟随）：去掉环、减少链接层数或换成普通文件后重试。"
			: "路径上的符号链接绕成了环或层数过多：去掉环或减少链接层数后重试。";
		const first = ruleFile
			? `${file} 这份规则文件读不了（也可能是它所在的某级目录进不去，它本身不一定存在），判断不了哪些文件该列`
			: `${file} 进不去、读不了或判断不了在不在`;
		expect(line({ file, reason: "unlistable", error: "ELOOP", source })).toBe(`无法加载：${first}，工作区的模型文件不完整，没有往下算；${remedy}`);
		// The remedy is the one chosen without source.
		const withoutSource = line({ file, reason: "unlistable", error: "ELOOP" });
		expect(withoutSource.endsWith(`；${remedy}`)).toBe(true);
	});

	it("keeps the general PARSE_FAILED text without the unlistable reason, and the code's own text for another code", async () => {
		await appI18n.changeLanguage("zh-CN");
		const general = "无法加载：有文件读不了或内容不合法（模型文件、元模型模块文件、动作目录或 models/roots.json），没有往下算。";
		const { file } = unlistable.details;
		const text = (code: string, details?: Record<string, unknown>) => shown(new AisepToolError(code, "m", false, undefined, details))[0];
		expect(text("PARSE_FAILED")).toBe(general);
		expect(text("PARSE_FAILED", { file: "models/a.ttl", error: "unexpected token" })).toBe(general);
		expect(text("PARSE_FAILED", { file, reason: "other", error: "EACCES" })).toBe(general);
		expect(text("PARSE_FAILED", { file, error: "unlistable" })).toBe(general);
		expect(text("PARSE_FAILED", { reason: "unlistable", error: "EACCES" })).toBe(general);
		expect(text("CONFLICT", unlistable.details)).toBe(`无法加载：${aisepCatalogs["zh-CN"]["error.code.CONFLICT"]}`);
	});

	it("names an unknown code, and calls anything without a code unexpected", async () => {
		await appI18n.changeLanguage("zh-CN");
		expect(shown(new AisepToolError("NEW_CODE", "boom", false))).toEqual(["无法加载：模型服务报错（NEW_CODE）。", "详情：boom"]);
		expect(shown(new TypeError("Failed to fetch"))).toEqual(["无法加载：出现了意外错误。", "详情：Failed to fetch"]);
		expect(shown("text")).toEqual(["无法加载：出现了意外错误。", "详情：text"]);
	});
});
