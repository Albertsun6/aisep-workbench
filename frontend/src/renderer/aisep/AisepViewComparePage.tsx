// One declared view on two commits (ADR-032 P1b "能比"): the members added and removed between them, each answered by
// its own model_query on that commit (§5.6), and the two drawings side by side (model_render_view on each ref, §5.16).
// Read-only. Each SVG is an <img> of a data: URL, as on the views page: its ids (arrow markers) stay inside the image,
// so the two drawings never resolve each other's markers.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { LayoutGrid } from "@/components/app-icons";
import { buttonVariants } from "@/components/ui/button";
import { PageTopbar, PageTopbarTitle } from "../components/PageTopbar";
import { AisepErrorText } from "./AisepApprovalProgress";
import { svgDataUrl } from "./AisepViewsPage";
import { modelClient } from "./AisepWorkbenchPage";
import { AisepToolError, QUERY_LIMIT_MAX, asSelect, type AisepModelClient, type Iri } from "./data/client";
import { shouldRetryAisep } from "./data/mcp-client";
import { useAisepT, type AisepT } from "./i18n";

/** An IRI that can go between <> in SPARQL as is (it comes from the address bar). */
const SAFE_IRI = /^https?:\/\/[^\s<>"{}|\\^`]+$/;
const COMMIT = /^[0-9a-f]{7,64}$/;

/**
 * Rows: none when `view` is not a view on that commit; one with no ?member when it has no members. A view is what
 * aisep/diff.py calls kind=view: typed arch:Diagram, arch:Catalog or arch:Matrix, directly or through rdfs:subClassOf.
 * Ordered so that a member's plain zh label comes before its zh-CN, zh-TW, ... ones: viewMembers takes the first, and
 * without an order the store's decides (the gate lets a relationship have several).
 */
export function viewMembersQuery(view: Iri): string {
	if (!SAFE_IRI.test(view)) throw new AisepToolError("INVALID_IRI", `not an IRI: ${view}`, false);
	return `SELECT ?member ?label WHERE {
  FILTER EXISTS { VALUES ?viewType { arch:Diagram arch:Catalog arch:Matrix } <${view}> a/rdfs:subClassOf* ?viewType }
  OPTIONAL { ?member arch:inView <${view}> OPTIONAL { ?member skos:prefLabel ?label FILTER(langMatches(lang(?label), "zh")) } }
} ORDER BY lang(?label) ?label`;
}

/** Every model of a commit. A model's root is its own (ADR-036): nothing in a member's IRI alone tells which model it is of. */
export const MODELS_QUERY = `SELECT ?model WHERE { ?model a arch:Model }`;

/** The slug of the model among `models` (`<root><slug>/` each) that `iri` is, or is a member of. */
export function iriModel(iri: Iri, models: readonly Iri[]): string | undefined {
	const model = models.filter((m) => iri.startsWith(m)).sort((a, b) => b.length - a.length)[0];
	return model?.split("/").at(-2);
}

async function modelIris(client: AisepModelClient, ref: string, signal: AbortSignal): Promise<Iri[]> {
	return asSelect(await client.query(MODELS_QUERY, { ref, limit: QUERY_LIMIT_MAX }, { signal })).rows.map((row) => row.model.value);
}

export interface ViewMembers {
	/** False when the commit has no such view. */
	exists: boolean;
	/** Member IRI -> label (the IRI's local name when it has no Chinese label). */
	members: Map<Iri, string>;
}

function localName(iri: Iri): string {
	return iri.slice(Math.max(iri.lastIndexOf("/"), iri.lastIndexOf("#")) + 1);
}

async function viewMembers(client: AisepModelClient, view: Iri, ref: string, signal: AbortSignal): Promise<ViewMembers> {
	const result = asSelect(await client.query(viewMembersQuery(view), { ref, limit: QUERY_LIMIT_MAX }, { signal }));
	if (result.truncated) throw new AisepToolError("RESULT_TRUNCATED", `the server truncated the members at ${result.rows.length} rows`, false);
	const members = new Map<Iri, string>();
	for (const row of result.rows) {
		if (row.member && !members.has(row.member.value)) members.set(row.member.value, row.label?.value ?? localName(row.member.value));
	}
	return { exists: result.rows.length > 0, members };
}

/** Members in `head` and not in `base` (added), and the other way round (removed), by IRI. */
export function memberChanges(base: ViewMembers, head: ViewMembers): { added: [Iri, string][]; removed: [Iri, string][] } {
	const only = (a: ViewMembers, b: ViewMembers) =>
		[...a.members].filter(([iri]) => !b.members.has(iri)).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
	return { added: only(head, base), removed: only(base, head) };
}

export function AisepViewComparePage({
	view,
	base,
	head,
	branch,
	client = modelClient,
}: {
	view: string;
	base: string;
	head: string;
	branch?: string;
	client?: AisepModelClient;
}) {
	const t = useAisepT();
	const valid = SAFE_IRI.test(view) && COMMIT.test(base) && COMMIT.test(head);
	const back = branch ? `#/aisep/gate/${branch.split("/").map(encodeURIComponent).join("/")}` : "#/aisep";
	return (
		<div className="flex min-h-0 flex-1 flex-col bg-background">
			<PageTopbar
				lead={
					<PageTopbarTitle as="h1" icon={<LayoutGrid className="size-icon-md" aria-hidden="true" />}>
						{t("gate.compare.title")}
					</PageTopbarTitle>
				}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="@container/compare flex w-full flex-col gap-4 px-6 pt-3 pb-6">
					<a href={back} className={`${buttonVariants({ variant: "link" })} self-start text-xs`}>
						{t(branch ? "gate.compare.backToGate" : "gate.back")}
					</a>
					{valid ? (
						<Compare client={client} view={view} base={base} head={head} t={t} />
					) : (
						<p role="alert" className="text-xs text-destructive">{t("gate.compare.invalid")}</p>
					)}
				</div>
			</div>
		</div>
	);
}

function Compare({ client, view, base, head, t }: { client: AisepModelClient; view: Iri; base: string; head: string; t: AisepT }) {
	const members = (ref: string) => ({
		queryKey: ["aisep", "views", "members", view, ref],
		queryFn: ({ signal }: { signal: AbortSignal }) => viewMembers(client, view, ref, signal),
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
	});
	const before = useQuery(members(base));
	const after = useQuery(members(head));
	const models = useQuery({
		queryKey: ["aisep", "views", "models", base, head],
		queryFn: async ({ signal }) => (await Promise.all([base, head].map((ref) => modelIris(client, ref, signal)))).flat(),
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
	});
	const error = before.error ?? after.error ?? models.error;
	const changes = before.data && after.data && models.data ? memberChanges(before.data, after.data) : undefined;
	const modelOf = (iri: Iri) => iriModel(iri, models.data ?? []);
	return (
		<>
			<p className="break-all font-mono text-caption text-muted-foreground" title={view}>
				{view}
			</p>
			<p className="font-mono text-caption text-muted-foreground">
				{t("gate.compare.refs", { base: base.slice(0, 7), head: head.slice(0, 7) })}
			</p>
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:-mt-4">
				{error || changes ? null : t("section.loading")}
			</p>
			{error ? (
				<p role="alert" className="text-xs text-destructive"><AisepErrorText k="gate.error" error={error} /></p>
			) : changes ? (
				<>
					{/* ADR-032 §4: a hand-written arch:inView from another model is legal, but the drawing leaves it out. */}
					{[...changes.added, ...changes.removed].some(([iri]) => modelOf(iri) !== modelOf(view)) ? (
						<p role="note" className="text-caption text-warning">{t("gate.compare.otherModelNote", { model: modelOf(view) ?? "" })}</p>
					) : null}
					<div className="grid grid-cols-1 gap-4 text-xs @3xl/compare:grid-cols-2">
						<MemberList title={t("gate.compare.added", { count: changes.added.length })} members={changes.added} modelOf={modelOf} model={modelOf(view)} className="text-success" t={t} />
						<MemberList title={t("gate.compare.removed", { count: changes.removed.length })} members={changes.removed} modelOf={modelOf} model={modelOf(view)} className="text-destructive" t={t} />
					</div>
				</>
			) : null}
			<div className="grid grid-cols-1 gap-4 @3xl/compare:grid-cols-2">
				<Drawing client={client} view={view} commit={base} exists={before.data?.exists} title={t("gate.compare.base", { commit: base.slice(0, 7) })} t={t} />
				<Drawing client={client} view={view} commit={head} exists={after.data?.exists} title={t("gate.compare.head", { commit: head.slice(0, 7) })} t={t} />
			</div>
		</>
	);
}

function MemberList({
	title,
	members,
	model,
	modelOf,
	className,
	t,
}: {
	title: string;
	members: [Iri, string][];
	/** The view's model: members from any other model are marked. */
	model: string | undefined;
	modelOf: (iri: Iri) => string | undefined;
	className: string;
	t: AisepT;
}) {
	return (
		<section aria-label={title} className="flex flex-col gap-1">
			<h2 className="font-medium text-foreground">{title}</h2>
			{members.length === 0 ? (
				<p className="text-muted-foreground">{t("gate.compare.none")}</p>
			) : (
				<ul className="flex flex-col gap-0.5">
					{members.map(([iri, label]) => {
						const other = modelOf(iri);
						return (
							<li key={iri} title={iri} className={className}>
								{label}
								{other !== model ? (
									<span className="ms-1 text-muted-foreground">{t("gate.compare.otherModel", { model: other ?? "?" })}</span>
								) : null}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

function Drawing({
	client,
	view,
	commit,
	exists,
	title,
	t,
}: {
	client: AisepModelClient;
	view: Iri;
	commit: string;
	exists: boolean | undefined;
	title: string;
	t: AisepT;
}) {
	const drawing = useQuery({
		queryKey: ["aisep", "views", "render", "compare", view, commit],
		queryFn: ({ signal }) => client.renderView({ view, ref: commit }, { signal }),
		enabled: exists === true,
		retry: shouldRetryAisep,
		staleTime: Number.POSITIVE_INFINITY,
	});
	const svg = drawing.data && drawing.data.format !== "bpmn-xml" ? drawing.data.svg : undefined;
	const src = useMemo(() => (svg ? svgDataUrl(svg) : undefined), [svg]);
	return (
		<section aria-label={title} className="flex min-w-0 flex-col gap-1">
			<h2 className="text-xs font-medium text-foreground">{title}</h2>
			<p role="status" aria-live="polite" className="text-xs text-muted-foreground empty:-mt-1">
				{exists === false || drawing.isError || drawing.data ? null : t("views.rendering")}
			</p>
			{exists === false ? (
				<p className="text-xs text-muted-foreground">{t("gate.compare.absent")}</p>
			) : drawing.isError ? (
				<p role="alert" className="text-xs text-destructive"><AisepErrorText k="views.renderError" error={drawing.error} /></p>
			) : drawing.data && !svg ? (
				<p className="text-xs text-muted-foreground">{t("gate.compare.noSvg")}</p>
			) : src ? (
				// White in both themes, as on the views page: the notations are drawn for a light background.
				<div className="overflow-auto rounded-md border border-border bg-white p-2">
					<img src={src} alt={title} className="max-w-full" />
				</div>
			) : null}
		</section>
	);
}
