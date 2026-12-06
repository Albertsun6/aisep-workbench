// The branch's approval progress on the gate page: 待批准 → 已批准待推送 → 已推送待合并 → 已合入 (data/approval-progress.ts).
// Unlike the rest of the gate page this one follows the branch, not the pinned commit: it polls and has a refresh
// button, so pushing and merging (done outside the workbench) show up without leaving the page.
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { Check, RefreshCw } from "@/components/app-icons";
import { Button } from "@/components/ui/button";
import { APPROVAL_STAGES, DEFAULT_MAIN_REF, approvalProgress, type ApprovalStage } from "./data/approval-progress";
import { AisepToolError, unlistableReason, type AisepModelClient, type UnlistableRemedy } from "./data/client";
import { McpProtocolError, shouldRetryAisep } from "./data/mcp-client";
import { aisepCatalogs, useAisepT, type AisepMessageKey, type AisepT } from "./i18n";

export const PROGRESS_POLL_MS = 15_000;

export function approvalProgressKey(branch: string) {
	return ["aisep", "approval-progress", branch] as const;
}

/** Stage names, shared by the gate page and the home page's branch list. */
export const APPROVAL_STAGE_TEXT: Record<ApprovalStage, AisepMessageKey> = {
	pending: "gate.progress.stage.pending",
	approved: "gate.progress.stage.approved",
	pushed: "gate.progress.stage.pushed",
	merged: "gate.progress.stage.merged",
};

const ERROR_CODE_PREFIX = "error.code.";

const UNLISTABLE_REMEDY_TEXT = {
	permission: "error.unlistableRemedy.permission",
	symlink: "error.unlistableRemedy.symlink",
	processFiles: "error.unlistableRemedy.processFiles",
	systemFiles: "error.unlistableRemedy.systemFiles",
	changed: "error.unlistableRemedy.changed",
	other: "error.unlistableRemedy.other",
} as const satisfies Record<UnlistableRemedy, AisepMessageKey>;

/**
 * An unlistable path (unlistableReason) in `keys`' words: the path or rule-file sentence, then the remedy for its error.
 * The symlink remedy also names "this .gitignore is itself a symbolic link" when the file is named .gitignore and is not
 * an absolute path, the shape of a .gitignore git reads as directory rules while listing models/ (the root's, models/'s
 * and those of the directories it walks below): git 2.54.0 does not follow a symbolic link there, but does at
 * info/exclude and core.excludesFile. A relative core.excludesFile named .gitignore that git does not also read as
 * directory rules (outside the worktree, outside models/, in an ignored directory or a nested repository) is told so
 * wrongly.
 */
export function unlistableText(
	t: AisepT,
	{ file, ruleFile, remedy }: { file: string; ruleFile: boolean; remedy: UnlistableRemedy },
	keys: { path: AisepMessageKey; ruleFile: AisepMessageKey },
): string {
	const gitignore = remedy === "symlink" && file.split("/").at(-1) === ".gitignore" && !file.startsWith("/");
	const remedyKey = gitignore ? "error.unlistableRemedy.symlinkGitignore" : UNLISTABLE_REMEDY_TEXT[remedy];
	return t(ruleFile ? keys.ruleFile : keys.path, { file, remedy: t(remedyKey) });
}

/** What an error means, in the app's language, by its code (aisep errors.CODES and the client's own). */
function errorText(error: unknown, t: AisepT): string {
	if (!(error instanceof AisepToolError || error instanceof McpProtocolError)) return t("error.unexpected");
	// PARSE_FAILED also means "the workspace's model files cannot be listed in full": a path (a directory, a file or a
	// rule file) cannot be entered, read or told present or not, for EACCES, ELOOP, EMFILE, EIO, "unknown" or another
	// error. Name it and give the remedy for details.error.
	const unlistable = unlistableReason(error);
	if (unlistable !== undefined)
		return unlistableText(t, unlistable, { path: "error.reason.unlistable", ruleFile: "error.reason.unlistableRules" });
	const key = `${ERROR_CODE_PREFIX}${error.code}`;
	if (!Object.hasOwn(aisepCatalogs.en, key)) return t("error.unknownCode", { code: error.code });
	return t(key as AisepMessageKey, error instanceof McpProtocolError ? { status: error.status } : undefined);
}

/** The original words (English or the server's own language), with the server's hint. */
function errorOriginal(error: unknown, t: AisepT): string {
	const message = error instanceof Error ? error.message : String(error);
	return error instanceof AisepToolError && error.hint ? t("error.withHint", { message, hint: error.hint }) : message;
}

/** The original words in small print, under the page's own text. */
export function AisepErrorDetail({ error }: { error: unknown }) {
	const t = useAisepT();
	return (
		<span className="block break-words text-caption text-muted-foreground">
			{t("error.detail", { detail: errorOriginal(error, t) })}
		</span>
	);
}

/** The one way AISEP pages show an error: `k` with what it means in the app's language, then the original words. */
export function AisepErrorText({ k, error }: { k: AisepMessageKey; error: unknown }) {
	const t = useAisepT();
	return (
		<>
			{t(k, { message: errorText(error, t) })}
			<AisepErrorDetail error={error} />
		</>
	);
}

export function AisepApprovalProgress({
	client,
	branch,
	mainRef,
}: {
	client: AisepModelClient;
	branch: string;
	/** The diff's resolved main (`base.mainRef`); origin/main when absent. */
	mainRef?: string | null;
}) {
	const t = useAisepT();
	const headingId = useId();
	const progress = useQuery({
		queryKey: [...approvalProgressKey(branch), mainRef ?? DEFAULT_MAIN_REF],
		queryFn: ({ signal }) => approvalProgress(client, branch, mainRef ?? DEFAULT_MAIN_REF, { signal }),
		retry: shouldRetryAisep,
		refetchInterval: PROGRESS_POLL_MS,
		refetchOnWindowFocus: true,
	});
	const current = progress.data ? APPROVAL_STAGES.indexOf(progress.data.stage) : -1;

	return (
		<section aria-labelledby={headingId} className="flex flex-col gap-2">
			<div className="flex items-center gap-2">
				<h2 id={headingId} className="text-control font-medium text-foreground">
					{t("gate.progress.title")}
				</h2>
				<Button
					variant="ghost"
					size="sm"
					disabled={progress.isFetching}
					onClick={() => void progress.refetch()}
				>
					<RefreshCw className="size-icon-sm" aria-hidden="true" />
					{t("gate.progress.refresh")}
				</Button>
			</div>
			{/* Mounted throughout, so a screen reader hears the stage change after a push or a merge. Once the stages are on
			    screen it is out of sight; its box is this wrapper's, not the page's. */}
			<div className={progress.isLoading ? "relative" : "relative -mt-2"}>
				<p role="status" aria-live="polite" className={progress.isLoading ? "text-xs text-muted-foreground" : "sr-only"}>
					{progress.isLoading
						? t("section.loading")
						: progress.data
							? t("gate.progress.current", { stage: t(APPROVAL_STAGE_TEXT[progress.data.stage]) })
							: null}
				</p>
			</div>
			{/* A failed poll keeps the last stage on screen (a brief disconnect must not blank it) and says it failed. */}
			{progress.data ? (
				<ol className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
					{APPROVAL_STAGES.map((stage, index) => {
						const done = index < current;
						const isCurrent = index === current;
						return (
							<li
								key={stage}
								aria-current={isCurrent ? "step" : undefined}
								className={
									isCurrent
										? "flex items-center gap-1 font-medium text-foreground"
										: done
											? "flex items-center gap-1 text-success"
											: "flex items-center gap-1 text-muted-foreground"
								}
							>
								{done ? (
									<Check className="size-icon-sm" aria-hidden="true" />
								) : (
									<span
										aria-hidden="true"
										className={isCurrent ? "size-2 rounded-full bg-logo-accent" : "size-2 rounded-full border border-border"}
									/>
								)}
								{t(APPROVAL_STAGE_TEXT[stage])}
							</li>
						);
					})}
				</ol>
			) : null}
			{progress.isError ? (
				<p role="alert" className="text-xs text-destructive"><AisepErrorText k="gate.error" error={progress.error} /></p>
			) : null}
			<p className="text-caption text-muted-foreground">{t("gate.progress.fetchNote")}</p>
		</section>
	);
}
