// Gate page (aisep docs/mcp-interface.md §8 step 5, §2 "关口页"): the branch's committed model changes against the
// main branch, the gate check on that same commit, and the one write the workbench does: record an approval.
import { useMutation, useMutationState, useQuery, useQueryClient, type MutationState } from "@tanstack/react-query";
import { Fragment, useId, useRef, useState } from "react";
import { AlertTriangle, Workflow } from "@/components/app-icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageTopbar, PageTopbarTitle } from "../components/PageTopbar";
import { APPROVAL_STAGE_TEXT, AisepApprovalProgress, AisepErrorText, approvalProgressKey } from "./AisepApprovalProgress";
import { AISEP_NS, DEFAULT_MAIN_REF, approvalCoverage, approvalProgress, coveringRecords, isCovered } from "./data/approval-progress";
import { modelClient, releaseCommitPrefix } from "./AisepWorkbenchPage";
import {
	APPROVED_QUERY,
	AisepToolError,
	QUERY_LIMIT_MAX,
	asSelect,
	iriColumn,
	type AisepModelClient,
	type ApprovalInput,
	type ApprovalResult,
	type Change,
	type DiffItem,
	type DiffKind,
	type DiffResult,
	type Finding,
	type GateId,
	type Iri,
	type QueryResult,
} from "./data/client";
import {
	GATE_SCOPE_OPTIONS,
	GATE_SCOPE_QUERY,
	RELEASE_DECISIONS_QUERY,
	RELEASE_VERSIONS_QUERY,
	homesFromRows,
	itemsAtGate,
	releaseVersions,
} from "./data/gate-scope";
import { McpProtocolError, shouldRetryAisep } from "./data/mcp-client";
import { useAisepList, useAisepT, type AisepMessageKey } from "./i18n";

/**
 * §5.9 approvedBy: an existing arch:Stakeholder that is not an aisep:AIAgent (AI cannot approve). The page offers only
 * the Stakeholders of the model being approved (?model): the approver must be a Stakeholder of the approved model
 * (arch:inModel), and the server's approval tool rejects any other with approver-not-in-model (aisep/approval.py).
 */
export const APPROVERS_QUERY = `PREFIX aisep: <https://aisep.example/ont/aisep#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?approver ?prefLabel ?model WHERE {
  ?approver a/rdfs:subClassOf* arch:Stakeholder ; skos:prefLabel ?prefLabel ; arch:inModel ?model .
  FILTER NOT EXISTS { ?approver a/rdfs:subClassOf* aisep:AIAgent }
  FILTER(lang(?prefLabel) = "zh")
}`;

/**
 * §5.9 approves (R4-5): elements, models or ADRs, but never an approval record, an AI activity or a Stakeholder (nor
 * their subclasses). The diff's kind already drops relationships, views and governance records; this catches the
 * Stakeholders, which the diff counts as elements.
 */
export const NOT_APPROVABLE_QUERY = `PREFIX aisep: <https://aisep.example/ont/aisep#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT DISTINCT ?element WHERE {
  VALUES ?excluded { arch:Stakeholder aisep:ApprovalRecord aisep:AgentActivity arch:QualifiedRelationship }
  ?element arch:inModel ?model ; a/rdfs:subClassOf* ?excluded .
}`;

export interface Approver {
	iri: Iri;
	prefLabel: string;
	/** The arch:Model IRI the Stakeholder belongs to, and its slug. */
	model: Iri;
	slug: string;
}

export function approversFromRows(result: QueryResult): Approver[] {
	return asSelect(result).rows.map((row) => ({ iri: row.approver.value, prefLabel: row.prefLabel.value, model: row.model.value, slug: slugOfModel(row.model.value) }));
}

/**
 * model_gate on a commit snapshot (§3.3) and record_approval (which runs the full gate again, §5.9 step 3) are the
 * slow calls: seconds on an idle machine, minutes on a loaded one. The default MCP timeout would cut them off.
 */
export const GATE_TIMEOUT_MS = 600_000;

/** A branch head is never on main, so GateRelease (mainline commits only, §5.9 step 1) is not offered here. */
export const BRANCH_GATES = ["GateRequirements", "GateArchitecture", "GateDesign", "GateMerge"] as const satisfies readonly GateId[];

/**
 * The slug of a model IRI, `<root><slug>/` (aisep spec §3). The root is the model's own (ADR-036), so only the last
 * segment tells. Not a model IRI: throws, as dropping the model would also drop its "approve the whole model again".
 */
function slugOfModel(iri: Iri): string {
	const slug = iri.match(/^https:\/\/[^/?#]+\/(?:[^/?#]+\/)*([A-Za-z0-9][A-Za-z0-9_-]*)\/$/)?.[1];
	if (slug === undefined) throw new AisepToolError("INVALID_IRI", `not a model IRI: ${iri}`, false);
	return slug;
}

/**
 * Models that are Approved on main (§5.9 check 6; aisep #95): once a model is approved as a whole (as the release
 * of 2026-11-24 did), any change to its members needs a new approval of the whole model.
 */
export const APPROVED_MODELS_QUERY = `SELECT ?model WHERE { ?model a arch:Model ; arch:approvalState arch:Approved }`;

/**
 * Slugs of the models whose content the diff changes: every file an item lives in, on either side (an element moved
 * between models changes both). Approval records under models/<slug>/governance/ and schema items are not model content.
 */
export function changedModels(diff: DiffResult): Set<string> {
	const slugs = new Set<string>();
	for (const item of diff.items ?? []) {
		if (item.kind === "schema") continue;
		for (const file of [...item.files.head, ...item.files.base]) {
			const slug = modelSlug(file);
			if (slug && !file.startsWith(`models/${slug}/governance/`)) slugs.add(slug);
		}
	}
	return slugs;
}

/** "models/<slug>/…" -> slug. */
function modelSlug(file: string | undefined): string | undefined {
	return file?.match(/^models\/([^/]+)\//)?.[1];
}

/** §5.9 approves: prefilled with the diff's added and modified elements, grouped by the model whose files hold them. */
export function approvalCandidates(diff: DiffResult, notApprovable: ReadonlySet<Iri>): Map<string, DiffItem[]> {
	const byModel = new Map<string, DiffItem[]>();
	for (const item of diff.items ?? []) {
		if (item.kind !== "element" || item.change === "removed" || notApprovable.has(item.iri)) continue;
		const slug = modelSlug(item.files.head[0]);
		if (!slug) continue;
		byModel.set(slug, [...(byModel.get(slug) ?? []), item]);
	}
	return byModel;
}

/** The approval for exactly the commit the user saw (headCommit) and the base it was compared with. */
export function approvalInput(
	branch: string,
	diff: DiffResult,
	choice: { model: string; gate: GateId; decision: "Approved" | "Rejected"; approvedBy: Iri; approves: Iri[] },
): ApprovalInput {
	if (diff.head.kind !== "ref") throw new Error("a gate approves a commit, never a worktree (§5.8)");
	return { ...choice, branch, headCommit: diff.head.commit, expectedBaseCommit: diff.base.commit };
}

type Decision = "Approved" | "Rejected";

/**
 * One approval write per branch head. The key lives in the shared mutation cache, so a page that is left and entered
 * again while the write is still running (the server runs the whole gate first: tens of seconds) sees it and waits.
 */
export function approvalMutationKey(branch: string, commit: string) {
	return ["aisep", "approval", branch, commit] as const;
}

const SEVERITY_TEXT: Record<Finding["severity"], AisepMessageKey> = {
	Violation: "gate.severity.Violation",
	Warning: "gate.severity.Warning",
	Info: "gate.severity.Info",
};

const CHANGE_TEXT: Record<Change, AisepMessageKey> = {
	added: "gate.change.added",
	modified: "gate.change.modified",
	removed: "gate.change.removed",
};
const CHANGE_CLASS: Record<Change, string> = {
	added: "text-success",
	modified: "text-warning",
	removed: "text-destructive",
};
const KIND_TEXT: Record<DiffKind, AisepMessageKey> = {
	element: "gate.kind.element",
	relationship: "gate.kind.relationship",
	view: "gate.kind.view",
	governance: "gate.kind.governance",
	schema: "gate.kind.schema",
	other: "gate.kind.other",
};
const GATE_TEXT: Record<(typeof BRANCH_GATES)[number] | "GateRelease", AisepMessageKey> = {
	GateRequirements: "gate.gates.GateRequirements",
	GateArchitecture: "gate.gates.GateArchitecture",
	GateDesign: "gate.gates.GateDesign",
	GateMerge: "gate.gates.GateMerge",
	GateRelease: "gate.gates.GateRelease",
};

function localName(iri: Iri): string {
	return iri.slice(Math.max(iri.lastIndexOf("/"), iri.lastIndexOf("#")) + 1);
}

export function AisepGatePage({ branch, client = modelClient }: { branch: string; client?: AisepModelClient }) {
	const t = useAisepT();
	// Entered once (§2): resolving the branch here pins head.commit; gate and approval use that commit, not the branch.
	const diff = useQuery({
		queryKey: ["aisep", "gate", "diff", branch],
		queryFn: ({ signal }) => client.diff({ head: branch, detail: "items" }, { signal }),
		retry: shouldRetryAisep,
		// §2 "进入页面一次": every visit diffs the branch head again; nothing refetches while the page is open, so the
		// commit on screen stays the one being approved.
		refetchOnMount: "always",
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});
	const head = diff.data?.head.kind === "ref" ? diff.data.head.commit : undefined;
	const queryClient = useQueryClient();
	const approvalRef = useRef<HTMLDivElement>(null);

	return (
		<div className="flex min-h-0 flex-1 flex-col bg-background">
			<PageTopbar
				lead={
					<PageTopbarTitle as="h1" icon={<Workflow className="size-icon-md" aria-hidden="true" />}>
						{t("gate.title", { branch })}
					</PageTopbarTitle>
				}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 pt-3 pb-6">
					<div className="flex items-center gap-2">
						<a href="#/aisep" className={`${buttonVariants({ variant: "link" })} text-xs`}>
							{t("gate.back")}
						</a>
						{/* A button, not an anchor: the hash is the route. */}
						{head && !diff.isError ? (
							<Button variant="link" className="text-xs" onClick={() => approvalRef.current?.scrollIntoView({ block: "start" })}>
								{t("gate.toApproval")}
							</Button>
						) : null}
					</div>
					<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:-mt-6">
						{diff.isLoading ? t("section.loading") : null}
					</p>
					{diff.isError ? (
						<p role="alert" className="text-xs text-destructive"><AisepErrorText k="gate.error" error={diff.error} /></p>
					) : diff.data && head ? (
						<>
							<p className="font-mono text-caption text-muted-foreground">
								{t("gate.commits", { head: head.slice(0, 7), base: diff.data.base.commit.slice(0, 7) })}
							</p>
							<AisepApprovalProgress client={client} branch={branch} mainRef={diff.data.base.mainRef} />
							<DiffSection diff={diff.data} branch={branch} head={head} />
							<CheckSection client={client} commit={head} />
							{/* Keyed by the commit: after "refresh this page" nothing chosen for the old one carries over. */}
							<div ref={approvalRef}>
								<ApprovalSection
									key={head}
									client={client}
									branch={branch}
									diff={diff.data}
									commit={head}
									onRefresh={() => {
										void diff.refetch();
										void queryClient.invalidateQueries({ queryKey: approvalProgressKey(branch) });
									}}
								/>
							</div>
						</>
					) : null}
				</div>
			</div>
		</div>
	);
}

function GateSection({
	titleKey,
	status,
	statusClassName = "text-muted-foreground",
	children,
}: {
	titleKey: AisepMessageKey;
	/**
	 * The section's status line, below its content. A section that ever has one always passes it (null when there is
	 * nothing to say), so that the live region stays mounted: a screen reader announces changes in a live region, not a
	 * region that mounts with its text. While empty it takes back the section's gap.
	 */
	status?: React.ReactNode;
	statusClassName?: string;
	children?: React.ReactNode;
}) {
	const t = useAisepT();
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="flex flex-col gap-2">
			<h2 id={headingId} className="text-control font-medium text-foreground">
				{t(titleKey)}
			</h2>
			{children}
			{status === undefined ? null : (
				<p role="status" aria-live="polite" className={`text-xs empty:-mt-2 ${statusClassName}`}>
					{status}
				</p>
			)}
		</section>
	);
}

function DiffSection({ diff, branch, head }: { diff: DiffResult; branch: string; head: string }) {
	const t = useAisepT();
	const all = diff.items ?? [];
	// ADR-032 P1b: views are listed on their own; they are never approved on their own (R4-5).
	const items = all.filter((item) => item.kind !== "view");
	const views = all.filter((item) => item.kind === "view");
	return (
		<GateSection titleKey="gate.diff.title">
			{diff.truncated ? <p role="note" className="text-caption text-warning">{t("section.truncated", { count: all.length })}</p> : null}
			{all.length === 0 ? (
				<p className="text-xs text-muted-foreground">{t("gate.diff.empty")}</p>
			) : items.length === 0 ? null : (
				<Table className="text-xs">
					<TableHeader>
						<TableRow>
							<TableHead>{t("gate.diff.column.change")}</TableHead>
							<TableHead>{t("gate.diff.column.kind")}</TableHead>
							<TableHead>{t("gate.diff.column.name")}</TableHead>
							<TableHead>{t("gate.diff.column.endpoints")}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{items.map((item) => (
							<TableRow key={item.iri}>
								<TableCell className={CHANGE_CLASS[item.change]}>{t(CHANGE_TEXT[item.change])}</TableCell>
								<TableCell>{t(KIND_TEXT[item.kind])}</TableCell>
								<TableCell title={item.iri}>{item.label ?? localName(item.iri)}</TableCell>
								<TableCell>
									{item.source && item.target
										? `${item.source.label ?? localName(item.source.iri)} → ${item.target.label ?? localName(item.target.iri)}`
										: ""}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
			{views.length > 0 ? <ViewChanges views={views} branch={branch} base={diff.base.commit} head={head} /> : null}
		</GateSection>
	);
}

/** The view page that compares one view's members on two commits (ADR-032 P1b). */
export function viewCompareHref(view: Iri, base: string, head: string, branch: string): string {
	const search = new URLSearchParams({ view, base, head, branch });
	return `#/aisep/views/compare?${search.toString()}`;
}

/** The model in an IRI under the default root; a model at a root of its own (ADR-036) is named by the file instead. */
function defaultRootModel(iri: Iri): string | undefined {
	return iri.match(/^https:\/\/aisep\.example\/model\/([^/#]+)[/#]/)?.[1];
}

function ViewChanges({ views, branch, base, head }: { views: DiffItem[]; branch: string; base: string; head: string }) {
	const t = useAisepT();
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="flex flex-col gap-1">
			<h3 id={headingId} className="text-xs font-medium text-foreground">
				{t("gate.views.title", { count: views.length })}
			</h3>
			<p role="note" className="text-caption text-muted-foreground">{t("gate.views.note")}</p>
			<Table className="text-xs">
				<TableHeader>
					<TableRow>
						<TableHead>{t("gate.diff.column.change")}</TableHead>
						<TableHead>{t("gate.diff.column.name")}</TableHead>
						<TableHead>{t("gate.views.column.model")}</TableHead>
						<TableHead>{t("gate.views.column.members")}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{views.map((item) => (
						<TableRow key={item.iri}>
							<TableCell className={CHANGE_CLASS[item.change]}>{t(CHANGE_TEXT[item.change])}</TableCell>
							<TableCell title={item.iri}>{item.label ?? localName(item.iri)}</TableCell>
							<TableCell>{defaultRootModel(item.iri) ?? modelSlug(item.files.head[0] ?? item.files.base[0]) ?? ""}</TableCell>
							<TableCell>
								<a href={viewCompareHref(item.iri, base, head, branch)} className={`${buttonVariants({ variant: "link" })} h-auto p-0 text-xs`}>
									{t("gate.views.compare")}
								</a>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</section>
	);
}

function CheckSection({ client, commit }: { client: AisepModelClient; commit: string }) {
	const t = useAisepT();
	const gate = useGateCheck(client, commit);
	return (
		<GateSection titleKey="gate.check.title">
			{/* Mounted throughout: the result arrives long after the page, and a screen reader hears it change here. */}
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:-mt-2">
				{gate.isLoading ? (
					t("section.loading")
				) : gate.data && !gate.isError ? (
					<>
						<span className={gate.data.result === "PASS" ? "font-medium text-success" : "font-medium text-destructive"}>
							{t(gate.data.result === "PASS" ? "gate.check.pass" : "gate.check.fail")}
						</span>{" "}
						<span className="tabular-nums">
							{t("gate.check.summary", {
								violations: gate.data.summary.violations,
								warnings: gate.data.summary.warnings,
								infos: gate.data.summary.infos,
							})}
						</span>
					</>
				) : null}
			</p>
			{gate.isError ? (
				<p role="alert" className="text-xs text-destructive"><AisepErrorText k="gate.error" error={gate.error} /></p>
			) : gate.data?.findings.length ? (
				<ul className="flex flex-col gap-1 text-xs">
					{gate.data.findings.map((finding, index) => (
						<li
							key={`${finding.focus}-${index}`}
							className={finding.severity === "Violation" ? "break-words text-destructive" : "break-words text-muted-foreground"}
						>
							{finding.severity === "Violation" ? (
								<AlertTriangle className="mr-1 inline size-icon-sm align-text-bottom" aria-hidden="true" />
							) : null}
							[{t(SEVERITY_TEXT[finding.severity])}] {finding.layer} {finding.message}
						</li>
					))}
				</ul>
			) : null}
		</GateSection>
	);
}

/** model_gate on the pinned commit (§2: `ref = head.commit`). */
function useGateCheck(client: AisepModelClient, commit: string) {
	return useQuery({
		queryKey: ["aisep", "gate", "check", commit],
		queryFn: ({ signal }) => client.gate({ ref: commit }, { signal, timeoutMs: GATE_TIMEOUT_MS }),
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
}

function ApprovalSection({
	client,
	branch,
	diff,
	commit,
	onRefresh,
}: {
	client: AisepModelClient;
	branch: string;
	diff: DiffResult;
	commit: string;
	/** Reads the branch again and pins its new head. */
	onRefresh: () => void;
}) {
	const t = useAisepT();
	const list = useAisepList();
	const queryClient = useQueryClient();
	const release = releaseCommitPrefix(branch) !== undefined;
	const notApprovable = useQuery({
		queryKey: ["aisep", "gate", "not-approvable", commit],
		enabled: !release,
		// The set only grows (every approval record and AI activity is in it): ask for the largest page (§5.6).
		queryFn: async ({ signal }) =>
			new Set(iriColumn(await client.query(NOT_APPROVABLE_QUERY, { ref: commit, limit: QUERY_LIMIT_MAX }, { signal }), "element")),
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
	// Which gate each changed element belongs to, and which of them main already approved (must be approved again).
	const scope = useQuery({
		queryKey: ["aisep", "gate", "scope", commit, diff.base.mainRef ?? DEFAULT_MAIN_REF],
		enabled: !release,
		queryFn: async ({ signal }) => {
			const [homes, approved] = await Promise.all([
				client.query(GATE_SCOPE_QUERY, { ref: commit, ...GATE_SCOPE_OPTIONS }, { signal }),
				client.query(APPROVED_QUERY, { ref: diff.base.mainRef ?? DEFAULT_MAIN_REF, limit: QUERY_LIMIT_MAX }, { signal }),
			]);
			return { homes: homesFromRows(homes), approved: new Set(iriColumn(approved, "element")) };
		},
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
	// The versions a release can name and what the release gate already decided about each, on R itself.
	const versions = useQuery({
		queryKey: ["aisep", "gate", "versions", commit],
		enabled: release,
		queryFn: async ({ signal }) => {
			const [found, decisions] = await Promise.all([
				client.query(RELEASE_VERSIONS_QUERY, { ref: commit, limit: QUERY_LIMIT_MAX }, { signal }),
				client.query(RELEASE_DECISIONS_QUERY, { ref: commit, limit: QUERY_LIMIT_MAX }, { signal }),
			]);
			return releaseVersions(found, decisions);
		},
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
	// Without the exclusion set there is no safe prefill (a Stakeholder would slip in): the form waits for it.
	const candidates = approvalCandidates(diff, notApprovable.data ?? new Set());
	const gateCheck = useGateCheck(client, commit);
	const approvers = useQuery({
		queryKey: ["aisep", "gate", "approvers", commit],
		queryFn: async ({ signal }) => approversFromRows(await client.query(APPROVERS_QUERY, { ref: commit }, { signal })),
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
	// Changed models that are Approved on main must be approved again as a whole (aisep #95).
	const approvedOnMain = useQuery({
		queryKey: ["aisep", "gate", "approved-models", diff.base.mainRef ?? DEFAULT_MAIN_REF],
		enabled: !release,
		queryFn: async ({ signal }) =>
			new Map(
				iriColumn(await client.query(APPROVED_MODELS_QUERY, { ref: diff.base.mainRef ?? DEFAULT_MAIN_REF }, { signal }), "model").map(
					(iri) => [slugOfModel(iri), iri],
				),
			),
		retry: shouldRetryAisep,
	});
	const reapprove = new Set([...changedModels(diff)].filter((slug) => approvedOnMain.data?.has(slug)));
	// A release approves one version of a model (aisep models/workbench :reqApproveRelease): any model with a human approver.
	const releasePrefix = releaseCommitPrefix(branch);
	const models = release
		? [...new Set((approvers.data ?? []).map((a) => a.slug))].sort()
		: [...new Set([...candidates.keys(), ...reapprove])].sort();
	// Only origin/main's tip may be released: a branch cut from an older R can be neither approved nor rejected, and
	// neither can one while the tip is unknown.
	const mainHead = useQuery({
		queryKey: ["aisep", "branches", "main"],
		queryFn: async ({ signal }) => (await client.branches({}, { signal })).main.commit,
		enabled: release,
		retry: shouldRetryAisep,
	});
	// The pinned head itself must be origin/main's tip (the branch name only says this is a release branch): a branch
	// whose head is an approval commit already has a decision, and one cut elsewhere is not R.
	const releaseBlocked = release && mainHead.data !== commit;
	const [chosenModel, setModel] = useState<string>();
	// A release names no model until the person picks one (#93: the alphabetically first was approved by mistake).
	const model =
		chosenModel !== undefined && models.includes(chosenModel) ? chosenModel : release ? undefined : models[0];
	const [chosenGate, setGate] = useState<GateId>();
	const [chosenApprover, setApprover] = useState<Iri | undefined>();
	// Boxes the user flipped from their default, per gate: another gate starts from its own defaults.
	const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
	const [chosenVersion, setVersion] = useState<Iri>();
	// The branch tip may already be an approval commit (an approval written earlier, from this page or elsewhere): then
	// the head on screen is that commit, and approving it writes a second approval on top. Same query (and cache entry)
	// as the progress bar above (AisepApprovalProgress), which polls it.
	const mainRef = diff.base.mainRef ?? DEFAULT_MAIN_REF;
	const progress = useQuery({
		queryKey: [...approvalProgressKey(branch), mainRef],
		queryFn: ({ signal }) => approvalProgress(client, branch, mainRef, { signal }),
		retry: shouldRetryAisep,
	});
	// What the pinned head already approved (repeat approval guard): a reload after an approval pins the approval commit,
	// whose own diff still offers the same elements. Read on the pinned commit, not the branch: the head never moves here.
	const coverage = useQuery({
		queryKey: ["aisep", "gate", "coverage", commit],
		queryFn: ({ signal }) => approvalCoverage(client, commit, { signal }),
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});
	// Which warning the user confirmed: a confirmation of "progress unknown" does not carry over to "already approved".
	const [confirmedFor, setConfirmedFor] = useState<"approved" | "unknown">();

	const items = model ? (candidates.get(model) ?? []) : [];
	// Only this model's Stakeholders: a choice left over from another model does not count. The only one is chosen for the
	// user (aisep models/workbench :reqSingleApproverPreselect); with two or more, none is.
	const modelApprovers = model ? (approvers.data ?? []).filter((a) => a.slug === model) : [];
	const approver =
		modelApprovers.length === 1
			? modelApprovers[0].iri
			: modelApprovers.some((a) => a.iri === chosenApprover)
				? chosenApprover
				: undefined;
	const wholeModel = !release && model !== undefined && reapprove.has(model) ? approvedOnMain.data?.get(model) : undefined;
	const at = (id: GateId) => itemsAtGate(items, id, scope.data?.homes ?? new Map(), scope.data?.approved ?? new Set());
	const defaultsOf = (id: GateId) => [...(wholeModel ? [wholeModel] : []), ...at(id).preselected.map((item) => item.iri)];
	// Where the form starts: the first gate with default ticks this head has not approved yet, else the one approved last
	// (newest record first), else none. All of it is read from Git, so a reload starts at the same gate. Until it is read
	// no gate is shown, so that none is swapped under the person reading it.
	const gateKnown = (coverage.data !== undefined || coverage.isError) && !approvedOnMain.isPending;
	const defaultGate = gateKnown
		? (BRANCH_GATES.find((id) => {
				const iris = defaultsOf(id);
				return iris.length > 0 && !(coverage.data && isCovered(coverage.data, id, iris));
			}) ?? BRANCH_GATES.find((id) => coverage.data?.approved[0]?.gate === `${AISEP_NS}${id}`))
		: undefined;
	const gate: GateId | undefined = release ? "GateRelease" : (chosenGate ?? defaultGate);
	// Without a gate nothing is ticked or offered; the notes below are the same at every gate.
	const atGate = at(gate ?? "GateArchitecture");
	const preselected = new Set(gate ? defaultsOf(gate) : []);
	// The merge check refuses these, and no gate offers them: say so instead of leaving the PR stuck without a word.
	const changedReleased = atGate.versions.filter((item) => scope.data?.approved.has(item.iri));
	const isChecked = (iri: Iri) => preselected.has(iri) !== flipped.has(`${gate} ${iri}`);
	const flip = (iri: Iri) =>
		setFlipped((prev) => {
			const next = new Set(prev);
			if (!next.delete(`${gate} ${iri}`)) next.add(`${gate} ${iri}`);
			return next;
		});
	// Never preselected, not even a single one (as the model, #93); a version already released on main cannot be chosen.
	const modelVersions = model ? (versions.data ?? []).filter((v) => v.model === modelApprovers[0]?.model) : [];
	const version = modelVersions.find((v) => v.iri === chosenVersion && v.state !== "Approved");
	const approves = release
		? version
			? [version.iri]
			: []
		: !gate
			? []
			: [...(wholeModel ? [wholeModel] : []), ...[...atGate.preselected, ...atGate.others].map((item) => item.iri)].filter(isChecked);
	const mutationKey = approvalMutationKey(branch, commit);
	// Set in the click handler itself: a second click before React re-renders the disabled button must not write again.
	const submitting = useRef(false);
	const record = useMutation({
		mutationKey,
		mutationFn: async (decision: Decision) => {
			if (release) {
				// main may have moved while the page was open: read it again right before writing.
				const tip = (await client.branches({})).main.commit;
				if (tip !== commit) {
					void queryClient.invalidateQueries({ queryKey: ["aisep", "branches", "main"] });
					throw new Error(t("gate.approval.releaseStale", { commit: commit.slice(0, 7), main: tip.slice(0, 7) }));
				}
			}
			return client.recordApproval(
				approvalInput(branch, diff, { model: model as string, gate: gate as GateId, decision, approvedBy: approver as Iri, approves }),
				{ timeoutMs: GATE_TIMEOUT_MS },
			);
		},
		// Main-branch rows stay Proposed until merge (§2); only the branch's own reads change: its changed-elements
		// count and its "approved on the branch, not merged" marks in the pending gates.
		// Only a failure frees the buttons again; a recorded decision is final for this head.
		onError: () => {
			submitting.current = false;
		},
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: ["aisep", "diff"] }),
				queryClient.invalidateQueries({ queryKey: ["aisep", "approved-on-branch", branch] }),
				queryClient.invalidateQueries({ queryKey: approvalProgressKey(branch) }),
			]),
	});
	// Every write for this head in this app, including one started by an earlier visit of the page.
	const attempts = useMutationState({
		filters: { mutationKey, exact: true },
		select: (mutation) => mutation.state as MutationState<ApprovalResult, Error, Decision>,
	});
	const writing = attempts.some((state) => state.status === "pending");
	const recorded = attempts.find((state) => state.status === "success")?.data;
	const last = attempts.at(-1);
	const failure = !writing && !recorded && last?.status === "error" ? last.error : null;
	const submit = (decision: Decision) => {
		if (submitting.current || writing || recorded) return;
		submitting.current = true;
		record.mutate(decision);
	};

	// Without main's approval state the page cannot tell whether a whole model must be approved again (aisep #95):
	// an approval of the elements alone would then fail the merge check.
	if (!release && approvedOnMain.isError) {
		return (
			<GateSection titleKey="gate.approval.title" status={null}>
				<p role="alert" className="text-xs text-destructive">
					<AisepErrorText k="gate.approval.approvedModelsFailed" error={approvedOnMain.error} />
				</p>
			</GateSection>
		);
	}
	if (notApprovable.isError || scope.isError) {
		return (
			<GateSection titleKey="gate.approval.title" status={null}>
				<p role="alert" className="text-xs text-destructive">
					<AisepErrorText k="gate.approval.notApprovableFailed" error={notApprovable.error ?? scope.error} />
				</p>
			</GateSection>
		);
	}
	if (release && versions.isError) {
		return (
			<GateSection titleKey="gate.approval.title" status={null}>
				<p role="alert" className="text-xs text-destructive">
					<AisepErrorText k="gate.approval.releaseVersionsFailed" error={versions.error} />
				</p>
			</GateSection>
		);
	}
	// isPending, not isLoading: an offline browser pauses the read, and no ownership must not look like "nothing owned".
	if (notApprovable.isLoading || (release ? versions.isPending : scope.isPending)) {
		return (
			<GateSection titleKey="gate.approval.title" status={t("section.loading")} />
		);
	}
	if (release && approvers.isError) {
		return (
			<GateSection titleKey="gate.approval.title" status={null}>
				<p role="alert" className="text-xs text-destructive">
					<AisepErrorText k="gate.approval.releaseApproversFailed" error={approvers.error} />
				</p>
			</GateSection>
		);
	}
	if (release && approvers.isLoading) {
		return (
			<GateSection titleKey="gate.approval.title" status={t("section.loading")} />
		);
	}
	if (models.length === 0 && !release && approvedOnMain.isPending) {
		return (
			<GateSection titleKey="gate.approval.title" status={t("section.loading")} />
		);
	}
	if (models.length === 0) {
		return (
			<GateSection titleKey="gate.approval.title" status={null}>
				<p className="text-xs text-muted-foreground">{t("gate.approval.none")}</p>
			</GateSection>
		);
	}
	const gateFailed = gateCheck.data?.result === "FAIL";
	// Already approved (tip adds Approved records), or unknown because the progress or what the head already approved
	// could not be read: ask first.
	const alreadyStage = progress.data && progress.data.stage !== "pending" ? progress.data.stage : undefined;
	const unknown = (progress.isError && !progress.data) || coverage.isError;
	const confirmReason = alreadyStage !== undefined ? "approved" : unknown ? "unknown" : undefined;
	// The same gate and elements are already approved on this head: approving again only writes a second record (the
	// server dedupes by head commit, and the head is now the approval commit). No confirmation lifts this; a rejection,
	// another gate or other elements still go through the confirmation above.
	const covered = !recorded && gate !== undefined && coverage.data !== undefined && isCovered(coverage.data, gate, approves);
	// The branch went on (seen by the progress poll): what is on screen is no longer what an approval would follow. The
	// page never moves to the new head by itself.
	const branchHead = progress.data?.head;
	const moved = branchHead !== undefined && branchHead !== commit;
	const needsConfirm = confirmReason !== undefined;
	const confirmedRepeat = confirmReason !== undefined && confirmedFor === confirmReason;
	const ready =
		approves.length > 0 &&
		approver !== undefined &&
		!writing &&
		!recorded &&
		!moved &&
		(progress.data !== undefined || progress.isError) &&
		(coverage.data !== undefined || coverage.isError) &&
		(release || !approvedOnMain.isPending) &&
		(!needsConfirm || confirmedRepeat) &&
		!releaseBlocked;
	// A failure is an alert of its own and leaves the status line empty, so it is not read twice.
	const status = writing
		? t("gate.approval.writing")
		: recorded
			? t(recorded.duplicate ? "gate.approval.duplicate" : "gate.approval.recorded", {
					record: localName(recorded.approval.iri),
					commit: recorded.commit.slice(0, 7),
				})
			: release && mainHead.isLoading
				? t("section.loading")
				: null;
	return (
		<GateSection
			titleKey="gate.approval.title"
			status={status}
			statusClassName={!writing && recorded ? "text-success" : undefined}
		>
			<div className="flex flex-wrap items-end gap-3 text-xs">
				{release || models.length > 1 ? (
					<LabeledSelect label={t("gate.approval.model")} value={model}
						onValueChange={(slug) => {
							setModel(slug);
							setVersion(undefined);
						}}
						placeholder={release ? t("gate.approval.releaseModelPlaceholder") : undefined}
						options={models.map((slug) => ({ value: slug, label: slug }))} />
				) : null}
				<LabeledSelect label={t("gate.approval.gate")} value={gate ?? ""} onValueChange={(value) => setGate(value as GateId)}
					placeholder={t(gateKnown ? "gate.approval.gatePlaceholder" : "section.loading")}
					options={(release ? (["GateRelease"] as const) : BRANCH_GATES).map((id) => ({ value: id, label: t(GATE_TEXT[id]) }))} />
				{modelApprovers.length ? (
					<LabeledSelect label={t("gate.approval.approver")} value={approver ?? ""} onValueChange={setApprover}
						placeholder={t("gate.approval.approverPlaceholder")}
						options={modelApprovers.map((a) => ({ value: a.iri, label: a.prefLabel }))} />
				) : model !== undefined && approvers.isSuccess ? (
					<p className="text-destructive">{t("gate.approval.noApprovers")}</p>
				) : !release && approvers.isError ? (
					<p role="alert" className="text-destructive">
						<AisepErrorText k="gate.approval.approversFailed" error={approvers.error} />
					</p>
				) : null}
			</div>
			{release ? (
				model === undefined ? null : modelVersions.length === 0 ? (
					<p role="alert" className="text-xs text-destructive">{t("gate.approval.releaseNoVersions", { model })}</p>
				) : (
					<>
						<fieldset className="flex flex-col gap-1 text-xs">
							<legend className="mb-1 text-muted-foreground">{t("gate.approval.releaseVersions")}</legend>
							{modelVersions.map((v) => (
								<label key={v.iri} className="flex flex-wrap items-center gap-x-2" title={v.iri}>
									<input
										type="radio"
										name="aisep-release-version"
										disabled={v.state === "Approved" || writing || recorded !== undefined}
										checked={version?.iri === v.iri}
										onChange={() => setVersion(v.iri)}
									/>
									<span>{v.label}</span>
									<span className="break-all font-mono text-muted-foreground">{v.packageUrl}</span>
									<span className={VERSION_STATE[v.state].className}>{t(VERSION_STATE[v.state].key)}</span>
								</label>
							))}
						</fieldset>
						{version && approver !== undefined ? (
							<p className="text-xs">
								{t("gate.approval.releaseApproves", {
									version: version.label,
									packageUrl: version.packageUrl,
									model,
									approver: modelApprovers.find((a) => a.iri === approver)?.prefLabel ?? "",
								})}
							</p>
						) : null}
					</>
				)
			) : (
				<>
					{gate ? (
						<fieldset className="flex flex-col gap-1 text-xs">
							<legend className="mb-1 text-muted-foreground">{t("gate.approval.approves", { gate: t(GATE_TEXT[gate]) })}</legend>
							{wholeModel ? (
								<CheckRow iri={wholeModel} checked={isChecked(wholeModel)} onFlip={flip}>
									{t("gate.approval.wholeModel", { model: model ?? "" })}
								</CheckRow>
							) : null}
							{atGate.preselected.map((item) => (
								<Fragment key={item.iri}>
									<CheckRow iri={item.iri} checked={isChecked(item.iri)} onFlip={flip}>
										{item.label ?? localName(item.iri)}
										{atGate.reapprove.has(item.iri) ? <span className="text-warning">{t("gate.approval.reapprove")}</span> : null}
									</CheckRow>
									{atGate.reapprove.has(item.iri) ? <ElaborationNote spec={item} items={diff.items ?? []} /> : null}
								</Fragment>
							))}
							{preselected.size === 0 ? <p className="text-muted-foreground">{t("gate.approval.gateNone", { gate: t(GATE_TEXT[gate]) })}</p> : null}
						</fieldset>
					) : null}
					{gate && atGate.others.length ? (
						<fieldset className="flex flex-col gap-1 text-xs">
							<legend className="mb-1 text-muted-foreground">{t("gate.approval.others")}</legend>
							{atGate.others.map((item) => (
								<Fragment key={item.iri}>
									<CheckRow iri={item.iri} checked={isChecked(item.iri)} onFlip={flip}>
										{item.label ?? localName(item.iri)}
										{atGate.reapprove.has(item.iri) ? <span className="text-warning">{t("gate.approval.reapprove")}</span> : null}
									</CheckRow>
									{atGate.reapprove.has(item.iri) ? <ElaborationNote spec={item} items={diff.items ?? []} /> : null}
								</Fragment>
							))}
						</fieldset>
					) : null}
					{atGate.versions.length ? (
						<p role="note" className="text-caption text-muted-foreground">
							{t("gate.approval.versionsElsewhere", { items: list(atGate.versions.map((i) => i.label ?? localName(i.iri))) })}
						</p>
					) : null}
					{changedReleased.length ? (
						<p role="note" className="text-xs text-warning">
							{t("gate.approval.versionsChanged", { items: list(changedReleased.map((i) => i.label ?? localName(i.iri))) })}
						</p>
					) : null}
					{atGate.facts.length ? (
						<p role="note" className="text-caption text-muted-foreground">
							{t("gate.approval.facts", { items: list(atGate.facts.map((i) => i.label ?? localName(i.iri))) })}
						</p>
					) : null}
				</>
			)}
			{release && mainHead.data !== undefined && releaseBlocked ? (
				<p role="alert" className="text-xs text-destructive">
					{commit.startsWith(releasePrefix ?? "")
						? t("gate.approval.releaseStale", { commit: commit.slice(0, 7), main: mainHead.data.slice(0, 7) })
						: t("gate.approval.releaseHeadNotR", { head: commit.slice(0, 7), main: mainHead.data.slice(0, 7) })}
				</p>
			) : release && mainHead.isError ? (
				<p role="alert" className="text-xs text-destructive">{t("gate.approval.releaseMainUnknown")}</p>
			) : null}
			{gateFailed ? <p className="text-xs text-destructive">{t("gate.approval.gateFailed")}</p> : null}
			{covered && gate && coverage.data ? (
				<p role="note" className="text-xs text-warning">
					{t("gate.approval.alreadyCovered", { records: list(coveringRecords(coverage.data, gate, approves).map(localName)) })}
				</p>
			) : null}
			{moved && !writing && recorded?.commit !== branchHead ? (
				<div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
					<p>{t("gate.approval.headMoved", { tip: branchHead.slice(0, 7), head: commit.slice(0, 7) })}</p>
					<Button variant="secondary" size="sm" onClick={onRefresh}>
						{t("gate.approval.refreshPage")}
					</Button>
				</div>
			) : null}
			{needsConfirm && !recorded ? (
				<div role="note" className="flex flex-col gap-1 text-xs text-warning">
					<p>
						{alreadyStage
							? t("gate.approval.alreadyApproved", { stage: t(APPROVAL_STAGE_TEXT[alreadyStage]) })
							: progress.isError && !progress.data
								? t("gate.approval.progressUnknown")
								: t("gate.approval.coverageUnknown")}
					</p>
					<label className="flex items-center gap-2 text-foreground">
						<Checkbox checked={confirmedRepeat} disabled={writing} onCheckedChange={(checked) => setConfirmedFor(checked === true ? confirmReason : undefined)} />
						{t("gate.approval.confirmRepeat")}
					</label>
				</div>
			) : null}
			<div className="flex gap-2">
				<Button variant="accent" size="sm" disabled={!ready || gateFailed || !gateCheck.isSuccess || covered}
					onClick={() => submit("Approved")}>
					{t("gate.approval.approve")}
				</Button>
				<Button variant="secondary" size="sm" disabled={!ready} onClick={() => submit("Rejected")}>
					{t("gate.approval.reject")}
				</Button>
			</div>
			{failure ? (
				<p role="alert" className="text-xs text-destructive">
					{failure instanceof AisepToolError && failure.code === "STALE_HEAD"
						? t("gate.approval.staleHead")
						: failure instanceof AisepToolError || failure instanceof McpProtocolError ? (
							<AisepErrorText k="gate.approval.failed" error={failure} />
						) : (
							// The page's own throw (releaseStale): already in the app's language.
							t("gate.approval.failed", { message: failure.message })
						)}
				</p>
			) : null}
		</GateSection>
	);
}

const VERSION_STATE = {
	Proposed: { key: "gate.approval.version.Proposed", className: "text-muted-foreground" },
	Approved: { key: "gate.approval.version.Approved", className: "text-success" },
	Rejected: { key: "gate.approval.version.Rejected", className: "text-warning" },
} as const satisfies Record<string, { key: AisepMessageKey; className: string }>;

const ELABORATION = `${AISEP_NS}Elaboration`;
const ARCH_NS = "https://meta.linked.archi/core#";
/** What moves an elaboration (aisep #259 folds only its source and target into its specification), not a new name. */
const ELABORATION_MOVES: ReadonlySet<Iri> = new Set([`${ARCH_NS}source`, `${ARCH_NS}target`, "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"]);
const ELABORATION_CHANGE = {
	added: "gate.approval.elaboration.added",
	removed: "gate.approval.elaboration.removed",
	modified: "gate.approval.elaboration.modified",
} as const satisfies Record<Change, AisepMessageKey>;

/**
 * Why a specification approved on main must be approved again when its elaborations changed (aisep #259: an
 * aisep:Elaboration added, removed, re-sourced or moved away changes the specification it targets). Lists the
 * elaborations in the diff that point at it now (a removed one: as on the base); one moved away points elsewhere, and an
 * elaboration of a model's own subclass is not recognised here: then only that it changed is said.
 */
function ElaborationNote({ spec, items }: { spec: DiffItem; items: readonly DiffItem[] }) {
	const t = useAisepT();
	const list = useAisepList();
	if (!spec.changedPredicates?.includes(ELABORATION)) return null;
	const changes = items.filter(
		(item) =>
			item.kind === "relationship" &&
			item.target?.iri === spec.iri &&
			item.types.includes(ELABORATION) &&
			(item.change !== "modified" || (item.changedPredicates ?? []).some((p) => ELABORATION_MOVES.has(p))),
	);
	return (
		<p className="pl-6 text-warning">
			{changes.length
				? t("gate.approval.elaboration.changed", {
						items: list(
							changes.map((item) =>
								t(ELABORATION_CHANGE[item.change], { source: item.source?.label ?? localName(item.source?.iri ?? item.iri) }),
							),
						),
					})
				: t("gate.approval.elaboration.unknown")}
		</p>
	);
}

function CheckRow({ iri, checked, onFlip, children }: { iri: Iri; checked: boolean; onFlip: (iri: Iri) => void; children: React.ReactNode }) {
	return (
		<label className="flex items-center gap-2" title={iri}>
			<Checkbox checked={checked} onCheckedChange={() => onFlip(iri)} />
			{children}
		</label>
	);
}

function LabeledSelect({
	label,
	value,
	onValueChange,
	options,
	placeholder,
}: {
	label: string;
	value: string | undefined;
	onValueChange: (value: string) => void;
	options: { value: string; label: string }[];
	placeholder?: string;
}) {
	const id = useId();
	return (
		<div className="flex flex-col gap-1">
			<span id={id} className="text-muted-foreground">{label}</span>
			<Select value={value} onValueChange={onValueChange}>
				<SelectTrigger size="sm" aria-labelledby={id} className="min-w-40">
					<SelectValue placeholder={placeholder} />
				</SelectTrigger>
				<SelectContent>
					{options.map((option) => (
						<SelectItem key={option.value} value={option.value}>
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}
