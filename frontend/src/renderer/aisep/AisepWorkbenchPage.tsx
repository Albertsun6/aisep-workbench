import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Workflow } from "@/components/app-icons";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Pressable } from "@/components/ui/pressable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageTopbar, PageTopbarTitle } from "../components/PageTopbar";
import { APPROVAL_STAGE_TEXT, AisepErrorText, approvalProgressKey, unlistableText } from "./AisepApprovalProgress";
import { approvalProgress } from "./data/approval-progress";
import { aoSessionSource, type AgentSessionBucket, type AgentSessionRow, type AgentSessionSource } from "./data/ao-sessions";
import { branchChanges, changedElementsView } from "./data/changed-elements";
import {
	AisepToolError,
	APPROVED_QUERY,
	ELEMENTS_QUERY,
	PENDING_QUERY,
	QUERY_LIMIT_MAX,
	elementsFromRows,
	iriColumn,
	type AisepModelClient,
	type ApprovalState,
	type BranchInfo,
	type Iri,
	type ModelElement,
} from "./data/client";
import { FixtureClient, fixtureClient } from "./data/fixture-client";
import { GATE_SCOPE_OPTIONS, GATE_SCOPE_QUERY, homesFromRows, type Home } from "./data/gate-scope";
import { McpModelClient, shouldRetryAisep } from "./data/mcp-client";
import { useAisepList, useAisepT, type AisepMessageKey } from "./i18n";

/** §8 step 3: the AISEP MCP Server when its URL is configured (e.g. http://127.0.0.1:8765/mcp), else offline fixtures. */
export function defaultModelClient(url: string | undefined = import.meta.env.VITE_AISEP_MCP_URL): AisepModelClient {
	return url ? new McpModelClient(url) : fixtureClient;
}

export const modelClient = defaultModelClient();

/**
 * A release approval branch (§5.9 "发布关口" step 1), cut by the session from origin/main's tip R (aisep.release
 * prepare; aisep models/workbench :adrReleaseStepsBySessionScript). Its page offers GateRelease only.
 */
export const RELEASE_BRANCH = /^approval\/release-([0-9a-f]{7})-[0-9]{14}$/;

/** The 7-hex prefix of the R a release approval branch was cut from; undefined for any other branch. */
export function releaseCommitPrefix(branch: string): string | undefined {
	return RELEASE_BRANCH.exec(branch)?.[1];
}

/** The gate page of a branch (§8 step 5), under the `/aisep/*` splat route (hash history). */
export function gateHref(branch: string): string {
	return `#/aisep/gate/${branch.split("/").map(encodeURIComponent).join("/")}`;
}

/** Placeholder workbench: three regions; "AI 进行中" reads live orchestrator sessions (ADR-013). */
export function AisepWorkbenchPage({
	client = modelClient,
	sessions = aoSessionSource,
}: {
	client?: AisepModelClient;
	sessions?: AgentSessionSource;
}) {
	const t = useAisepT();
	const list = useAisepList();
	const elements = useQuery({
		queryKey: ["aisep", "elements"],
		queryFn: async ({ signal }) => elementsFromRows(await client.query(ELEMENTS_QUERY, {}, { signal })),
		retry: shouldRetryAisep,
	});
	// §5.4: L0–L2 violations already on the main branch; normally none.
	const findings = useQuery({
		queryKey: ["aisep", "findings"],
		queryFn: ({ signal }) => client.findings({}, { signal }),
		retry: shouldRetryAisep,
	});
	const [showViolations, setShowViolations] = useState(false);
	const violationsId = useId();
	const openViolations = findings.data?.openViolations;
	const violationFocus = new Set(showViolations ? openViolations?.items.flatMap((item) => item.focus ?? []) : []);
	const pending = useQuery({
		queryKey: ["aisep", "pending"],
		queryFn: async ({ signal }) => elementsFromRows(await client.query(PENDING_QUERY, {}, { signal })),
		retry: shouldRetryAisep,
	});
	// Which gate each pending element waits for; a fact recorded after an approval waits for none and is not pending.
	// The recorded offline fixtures have no answer for it: the list then shows as before, without the gate names.
	const homes = useQuery({
		queryKey: ["aisep", "pending-homes"],
		queryFn: async ({ signal }) => homesFromRows(await client.query(GATE_SCOPE_QUERY, GATE_SCOPE_OPTIONS, { signal })),
		enabled: !(client instanceof FixtureClient),
		retry: shouldRetryAisep,
	});
	const pendingItems = pending.data?.elements.filter((item) => homes.data?.get(item.iri) !== "fact");
	// §2 row 3 (Q2=A): approvals are committed on the session branch, so main still derives Proposed until the merge;
	// each session branch is asked which elements its own records approve, so nobody approves them twice.
	const agentSessions = useAgentSessions(sessions);
	const branches = [...new Set(agentSessions.data?.flatMap((row) => row.branch ?? []) ?? [])].sort();
	const approvedOnBranch = useQueries({
		queries: branches.map((branch) => ({
			queryKey: ["aisep", "approved-on-branch", branch],
			queryFn: async ({ signal }: { signal: AbortSignal }) =>
				iriColumn(await client.query(APPROVED_QUERY, { ref: branch, limit: QUERY_LIMIT_MAX }, { signal }), "element"),
			refetchInterval: CHANGED_ELEMENTS_REFRESH_MS,
			retry: shouldRetryAisep,
		})),
	});
	const approvedBranches = new Map<Iri, string[]>();
	const unknownBranches: string[] = [];
	approvedOnBranch.forEach((result, index) => {
		// A branch the model repo does not have (REF_NOT_FOUND) has no approvals to mark. Any other failure (server
		// down, a truncated answer …) means we do not know, and must say so rather than show "not approved".
		if (result.isError && !(result.error instanceof AisepToolError && result.error.code === "REF_NOT_FOUND")) {
			unknownBranches.push(branches[index]);
			return;
		}
		for (const iri of result.data ?? []) approvedBranches.set(iri, [...(approvedBranches.get(iri) ?? []), branches[index]]);
	});

	return (
		<div className="flex min-h-0 flex-1 flex-col bg-background">
			<PageTopbar
				lead={
					<PageTopbarTitle as="h1" icon={<Workflow className="size-icon-md" aria-hidden="true" />}>
						{t("page.title")}
					</PageTopbarTitle>
				}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 pt-3 pb-6">
					{client instanceof FixtureClient ? (
						<p className="text-xs text-muted-foreground">{t("page.fixtureNotice")}</p>
					) : null}
					<ElementSection
						titleKey="section.gates.title"
						items={pendingItems}
						truncated={pending.data?.truncated}
						meta={(item) => {
							const onBranches = approvedBranches.get(item.iri);
							if (onBranches) return t("section.gates.approvedOnBranch", { branch: list(onBranches) });
							if (!homes.data) return null;
							return t(PENDING_AT[homes.data.get(item.iri) ?? "none"]);
						}}
						isLoading={pending.isLoading}
						isError={pending.isError}
					>
						{homes.isError ? (
							<p role="note" className="text-caption text-warning">
								<AisepErrorText k="section.gates.homesUnknown" error={homes.error} />
							</p>
						) : null}
						<GateBranches client={client} gateLinks={!(client instanceof FixtureClient)} />
						{unknownBranches.length ? (
							<p role="alert" className="text-caption text-warning">
								{t("section.gates.branchMarksUnknown", { branches: list(unknownBranches) })}
							</p>
						) : null}
					</ElementSection>
					<ElementSection
						titleKey="section.architecture.title"
						items={elements.data?.elements}
						truncated={elements.data?.truncated}
						highlight={violationFocus}
						meta={(item) => t(STATE_TEXT[item.approvalState ?? "none"])}
						isLoading={elements.isLoading}
						isError={elements.isError}
						adornment={
							openViolations && openViolations.count > 0 ? (
								<button
									type="button"
									aria-expanded={showViolations}
									aria-controls={showViolations ? violationsId : undefined}
									onClick={() => setShowViolations((open) => !open)}
									className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
								>
									<Badge variant="error" className="tabular-nums">
										{t("section.architecture.violations", { count: openViolations.count })}
									</Badge>
								</button>
							) : null
						}
					>
						{showViolations && openViolations ? (
							<ul id={violationsId} aria-label={t("section.architecture.violationsList")} className="flex flex-col gap-1 text-xs text-destructive">
								{openViolations.items.map((item, index) => (
									<li key={`${item.focus}-${index}`} className="break-words">
										{item.layer} {item.message}
									</li>
								))}
							</ul>
						) : null}
					</ElementSection>
					<AiActivitySection source={sessions} client={client} gateLinks={!(client instanceof FixtureClient)} />
				</div>
			</div>
		</div>
	);
}

function Section({
	titleKey,
	adornment,
	children,
}: {
	titleKey: AisepMessageKey;
	adornment?: React.ReactNode;
	children: React.ReactNode;
}) {
	const t = useAisepT();
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="flex flex-col gap-2">
			<div className="flex items-center gap-2">
				<h2 id={headingId} className="text-control font-medium text-foreground">
					{t(titleKey)}
				</h2>
				{adornment}
			</div>
			{children}
		</section>
	);
}

function ElementSection({
	titleKey,
	items,
	truncated,
	highlight,
	meta,
	isLoading,
	isError,
	adornment,
	children,
}: {
	titleKey: AisepMessageKey;
	items: ModelElement[] | undefined;
	truncated?: boolean;
	highlight?: ReadonlySet<Iri>;
	/** Shown after the name, e.g. the derived approval state. */
	meta?: (item: ModelElement) => React.ReactNode;
	isLoading: boolean;
	isError: boolean;
	adornment?: React.ReactNode;
	children?: React.ReactNode;
}) {
	const t = useAisepT();
	return (
		<Section titleKey={titleKey} adornment={adornment}>
			{children}
			{/* Mounted throughout: a screen reader announces changes in a live region, not a region that mounts with its text. */}
			<p role="status" aria-live="polite" className="text-caption tabular-nums text-muted-foreground empty:-mt-2">
				{isLoading ? t("section.loading") : isError ? null : items?.length ? t("section.count", { count: items.length }) : t("section.empty")}
			</p>
			{isError ? (
				<p role="alert" className="text-xs text-destructive">{t("section.error")}</p>
			) : items?.length ? (
				<>
					{truncated ? (
						<p role="note" className="text-caption text-warning">{t("section.truncated", { count: items.length })}</p>
					) : null}
					<ul className="divide-y divide-border">
						{items.map((item) => {
							const flagged = highlight?.has(item.iri) ?? false;
							return (
								<li
									key={item.iri}
									data-violation={flagged || undefined}
									className={flagged ? "relative break-words py-2 text-xs font-medium text-destructive" : "break-words py-2 text-xs text-foreground"}
									title={item.iri}
								>
									{flagged ? (
										<>
											<AlertTriangle className="mr-1 inline size-icon-sm align-text-bottom" aria-hidden="true" />
											<span className="sr-only">{t("gate.severity.Violation")} </span>
										</>
									) : null}
									{item.prefLabel}
									{meta?.(item) ? <span className="ml-2 font-normal text-muted-foreground">{meta(item)}</span> : null}
								</li>
							);
						})}
					</ul>
				</>
			) : null}
		</Section>
	);
}

/** The branch list follows pushes and merges done outside the workbench; the server reads refs only, never fetches. */
export const GATE_BRANCHES_REFRESH_MS = 15_000;

/**
 * A release approval branch is listed while it waits for a decision (its head is still R, which is on main and changes
 * no model) and, once decided, until its approval commit is merged (aisep models/workbench :acReleaseBranchListed).
 */
function isReleaseRow(info: BranchInfo): boolean {
	const prefix = releaseCommitPrefix(info.branch);
	return prefix !== undefined && (info.head.startsWith(prefix) || !info.mergedIntoMain);
}

/** "待批准关口" entry points (model_branches, §5.11): local branches with model changes not yet on main, each row a link. */
function GateBranches({ client, gateLinks }: { client: AisepModelClient; gateLinks: boolean }) {
	const t = useAisepT();
	const headingId = useId();
	const branches = useQuery({
		queryKey: ["aisep", "branches"],
		queryFn: async ({ signal }) => {
			const { branches: all, main } = await client.branches({}, { signal });
			return { main, rows: all.filter((b) => isReleaseRow(b) || (b.hasModelChanges && !b.mergedIntoMain)) };
		},
		refetchInterval: GATE_BRANCHES_REFRESH_MS,
		retry: shouldRetryAisep,
	});
	const data = branches.data;
	return (
		<div className="flex flex-col gap-1">
			<h3 id={headingId} className="text-xs font-medium text-muted-foreground">{t("section.gates.branches.title")}</h3>
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:-mt-1">
				{branches.isLoading ? t("section.loading") : data && !data.rows.length ? t("section.gates.branches.empty") : null}
			</p>
			{/* A failed poll keeps the last list on screen and says the refresh failed (as the gate page's progress does). */}
			{data?.rows.length ? (
				<>
					{gateLinks ? null : <p className="text-caption text-muted-foreground">{t("section.aiActivity.gateNeedsServer")}</p>}
					<ul aria-labelledby={headingId} className="divide-y divide-border">
						{data.rows.map((info) => (
							<li key={info.branch}>
								<GateBranchRow client={client} info={info} main={data.main} gateLinks={gateLinks} listUpdatedAt={branches.dataUpdatedAt} />
							</li>
						))}
					</ul>
				</>
			) : null}
			{branches.isError ? (
				<p role="alert" className="text-xs text-destructive">
					<AisepErrorText k={data ? "section.gates.branches.refreshFailed" : "section.gates.branches.error"} error={branches.error} />
				</p>
			) : null}
			<p className="text-caption text-muted-foreground">{t("section.gates.branches.note")}</p>
		</div>
	);
}

function GateBranchRow({
	client,
	info,
	main,
	gateLinks,
	listUpdatedAt,
}: {
	client: AisepModelClient;
	info: BranchInfo;
	main: { ref: string; commit: string };
	gateLinks: boolean;
	/** When the branch list last loaded successfully: a failed row tries again only then. */
	listUpdatedAt: number;
}) {
	const t = useAisepT();
	// Every input of the stage is in the key (the refs' commits), so it is recomputed exactly when one moves; the gate
	// page's invalidation of approvalProgressKey(branch) after an approval reaches this entry too.
	const progress = useQuery({
		queryKey: [...approvalProgressKey(info.branch), main.ref, info.head, info.remoteHead, main.commit],
		queryFn: ({ signal }) => approvalProgress(client, info.branch, main.ref, { signal }),
		enabled: gateLinks,
		staleTime: Number.POSITIVE_INFINITY,
		retry: shouldRetryAisep,
	});
	// Nothing moves the key after a failure, so a failed computation tries again, but only after the list itself was read
	// again: while the server is down the list's one call per interval fails and no row asks (not one call per row).
	// A read already running is left alone (refetch would cancel and resend it).
	const { isError: progressFailed, isFetching: progressFetching, refetch: refetchProgress } = progress;
	const seenListUpdate = useRef(listUpdatedAt);
	useEffect(() => {
		if (seenListUpdate.current === listUpdatedAt) return;
		seenListUpdate.current = listUpdatedAt;
		if (progressFailed && !progressFetching) void refetchProgress();
	}, [listUpdatedAt, progressFailed, progressFetching, refetchProgress]);
	const progressUnknown = gateLinks && progress.isError && !progress.data;
	const reasonId = useId();
	const content = (
		<>
			<span className="min-w-0 break-all font-mono text-foreground">{info.branch}</span>
			<span className="font-mono text-muted-foreground">{info.head.slice(0, 7)}</span>
			{releaseCommitPrefix(info.branch) !== undefined ? <Badge>{t("section.gates.branches.release")}</Badge> : null}
			{info.unpushed ? <Badge variant="warning">{t("section.gates.branches.unpushed")}</Badge> : null}
			<span className="ml-auto shrink-0 text-muted-foreground">
				{!gateLinks ? null : progress.data ? (
					t(APPROVAL_STAGE_TEXT[progress.data.stage])
				) : progressUnknown ? (
					t("section.gates.branches.progressUnknown")
				) : (
					t("section.loading")
				)}
			</span>
		</>
	);
	const rowClass = "flex items-center gap-3 py-2 text-xs";
	if (!gateLinks) return <div className={`${rowClass} px-1`}>{content}</div>;
	return (
		<>
			<a
				href={gateHref(info.branch)}
				title={t("section.aiActivity.openGate", { branch: info.branch })}
				aria-describedby={progressUnknown ? reasonId : undefined}
				className={`${rowClass} rounded-sm px-1 hover:bg-interactive-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60`}
			>
				{content}
			</a>
			{/* Below the link, so the link's name stays the row itself. */}
			{progressUnknown ? (
				<p id={reasonId} className="px-1 pb-2 text-caption text-muted-foreground">
					<AisepErrorText k="gate.error" error={progress.error} />
				</p>
			) : null}
		</>
	);
}

/** AO pushes session changes over SSE to its own views; this area polls the same endpoint instead (ADR-013: read-only). */
export const AGENT_SESSIONS_REFRESH_MS = 5_000;

const BUCKET_ORDER: Record<AgentSessionBucket, number> = { needsYou: 0, inProgress: 1, inReview: 2, finished: 3 };

const BUCKET_LABEL: Record<AgentSessionBucket, AisepMessageKey> = {
	needsYou: "section.aiActivity.bucket.needsYou",
	inProgress: "section.aiActivity.bucket.inProgress",
	inReview: "section.aiActivity.bucket.inReview",
	finished: "section.aiActivity.bucket.finished",
};

/** Rows that need the user come first; the sort is stable inside a bucket. */
function orderAgentSessions(rows: readonly AgentSessionRow[]): AgentSessionRow[] {
	return [...rows].sort((a, b) => BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket]);
}

/** One cache entry for the orchestrator sessions, shared by the AI activity area and the pending-gate marks. */
function useAgentSessions(source: AgentSessionSource) {
	return useQuery({
		queryKey: ["aisep", "agent-sessions"],
		queryFn: async () => orderAgentSessions(await source.list()),
		refetchInterval: AGENT_SESSIONS_REFRESH_MS,
	});
}

function AiActivitySection({
	source,
	client,
	gateLinks,
}: {
	source: AgentSessionSource;
	client: AisepModelClient;
	/** False with the offline fixtures: a gate page needs the model server. */
	gateLinks: boolean;
}) {
	const t = useAisepT();
	const sessions = useAgentSessions(source);
	return (
		<Section titleKey="section.aiActivity.title">
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:-mt-2">
				{sessions.isLoading ? t("section.loading") : sessions.data?.length === 0 && !sessions.isError ? t("section.aiActivity.empty") : null}
			</p>
			{!gateLinks && !sessions.isError && sessions.data?.some((row) => row.branch) ? (
				<p className="text-caption text-muted-foreground">{t("section.aiActivity.gateNeedsServer")}</p>
			) : null}
			{sessions.isError ? (
				<p role="alert" className="text-xs text-destructive">{t("section.aiActivity.error")}</p>
			) : sessions.data?.length ? (
				<Table className="text-xs">
					<TableHeader>
						<TableRow>
							<TableHead>{t("section.aiActivity.column.agent")}</TableHead>
							<TableHead>{t("section.aiActivity.column.task")}</TableHead>
							<TableHead>{t("section.aiActivity.column.status")}</TableHead>
							<TableHead>{t("section.aiActivity.column.branch")}</TableHead>
							<TableHead>{t("section.aiActivity.column.changedElements")}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{sessions.data.map((row) => (
							<TableRow key={row.sessionRef}>
								<TableCell>{row.agent ?? t("section.aiActivity.unknownAgent")}</TableCell>
								<TableCell className="min-w-40 max-w-80 break-words whitespace-normal">{row.task}</TableCell>
								<TableCell title={row.rawStatus}>{t(BUCKET_LABEL[row.bucket])}</TableCell>
								<TableCell className="font-mono">
									{row.branch && !gateLinks ? (
										row.branch
									) : row.branch ? (
										<a
											href={gateHref(row.branch)}
											title={t("section.aiActivity.openGate", { branch: row.branch })}
											className={buttonVariants({ variant: "link" })}
										>
											{row.branch}
										</a>
									) : (
										<span className="font-sans text-muted-foreground">{t("section.aiActivity.noBranch")}</span>
									)}
								</TableCell>
								<TableCell>
									{row.branch ? (
										<ChangedElementsCell client={client} branch={row.branch} />
									) : (
										<span className="text-muted-foreground">—</span>
									)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			) : null}
		</Section>
	);
}

const STATE_TEXT: Record<ApprovalState | "none", AisepMessageKey> = {
	Proposed: "state.Proposed",
	Approved: "state.Approved",
	Rejected: "state.Rejected",
	Superseded: "state.Superseded",
	none: "state.none",
};

const PENDING_AT: Record<Home | "none", AisepMessageKey> = {
	GateRequirements: "section.gates.at.GateRequirements",
	GateArchitecture: "section.gates.at.GateArchitecture",
	GateDesign: "section.gates.at.GateDesign",
	GateMerge: "section.gates.at.GateMerge",
	GateRelease: "section.gates.at.GateRelease",
	fact: "section.gates.at.none",
	none: "section.gates.at.none",
};

/** Worktree edits do not move the branch head, so there is no other invalidation signal (§8 step 4). */
export const CHANGED_ELEMENTS_REFRESH_MS = 15_000;

const CHANGED_ELEMENTS_TEXT = {
	noModels: "section.aiActivity.changed.noModels",
	branchNotInRepo: "section.aiActivity.changed.branchNotInRepo",
	cannotCompare: "section.aiActivity.changed.cannotCompare",
	parseFailed: "section.aiActivity.changed.parseFailed",
	unavailable: "section.aiActivity.changedElementsUnavailable",
} as const satisfies Record<string, AisepMessageKey>;

const UNLISTABLE_TEXT = {
	path: "section.aiActivity.changed.unlistable",
	ruleFile: "section.aiActivity.changed.unlistableRules",
} as const satisfies Record<string, AisepMessageKey>;

function ChangedElementsCell({ client, branch }: { client: AisepModelClient; branch: string }) {
	const t = useAisepT();
	const list = useAisepList();
	const diff = useQuery({
		queryKey: ["aisep", "diff", "wt", branch],
		queryFn: ({ signal }) => branchChanges(client, branch, { signal }),
		refetchInterval: CHANGED_ELEMENTS_REFRESH_MS,
		retry: shouldRetryAisep,
	});
	const [open, setOpen] = useState(false);
	const detailId = useId();
	if (diff.isLoading) return <span className="text-muted-foreground">{t("section.loading")}</span>;
	const view = changedElementsView(diff.data, diff.error);
	if (view.kind !== "count") {
		const text = view.kind === "unlistable" ? unlistableText(t, view, UNLISTABLE_TEXT) : t(CHANGED_ELEMENTS_TEXT[view.kind]);
		return <span className="whitespace-normal text-muted-foreground wrap-anywhere">{text}</span>;
	}
	const { element: el, relationship: rel } = view.counts;
	return (
		<>
			{/* The ring sits on the wrapper because styles.css strips it from the focused element itself. */}
			<span className="inline-flex items-center gap-2 rounded-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
				<Pressable
					aria-expanded={open}
					aria-controls={open ? detailId : undefined}
					aria-label={t("section.aiActivity.changed.showDetail", { count: view.count })}
					onClick={() => setOpen((value) => !value)}
					className="flex items-center gap-1 py-1 tabular-nums"
				>
					{open ? <ChevronDown className="size-icon-sm" aria-hidden="true" /> : <ChevronRight className="size-icon-sm" aria-hidden="true" />}
					{view.count}
				</Pressable>
				{view.dirty ? <span className="text-muted-foreground">{t("section.aiActivity.changed.dirty")}</span> : null}
				{view.incomplete ? <span className="text-warning">{t("section.aiActivity.changed.incomplete")}</span> : null}
			</span>
			{open ? (
				<div id={detailId} className="flex max-w-80 min-w-48 flex-col gap-1 pb-1 break-words whitespace-normal text-caption text-muted-foreground">
					<p>
						{t("section.aiActivity.changed.detail", {
							added: el.added, modified: el.modified, removed: el.removed,
							relAdded: rel.added, relModified: rel.modified, relRemoved: rel.removed, base: view.baseCommit.slice(0, 7),
						})}
					</p>
					{view.viaRef ? <p>{t("section.aiActivity.changed.viaRef")}</p> : null}
					{view.incomplete ? (
						<p className="break-all text-warning">{t("section.aiActivity.changed.failedFiles", { files: list(view.failedFiles) })}</p>
					) : null}
				</div>
			) : null}
		</>
	);
}
