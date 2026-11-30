// Which gate each element belongs to: a content gate preselects only its own elements, a release names exactly one
// aisep:Deployable. Facts recorded after an approval (test results, feedback) belong to no gate: nobody approves them,
// so adding one never asks for a new approval.
import {
	AisepToolError,
	QUERY_LIMIT_MAX,
	asSelect,
	type DiffItem,
	type GateId,
	type Iri,
	type QueryResult,
	type SelectResult,
} from "./client";

export type Home = GateId | "fact";

const NS = {
	aisep: "https://aisep.example/ont/aisep#",
	am4: "https://meta.linked.archi/archimate4/onto#",
	ad: "https://meta.linked.archi/arch-decision#",
	bpmn: "https://meta.linked.archi/bpmn/onto#",
	uml: "https://meta.linked.archi/uml/onto#",
	c4: "https://meta.linked.archi/c4/onto#",
	ddd: "https://aisep.example/ont/ddd#",
} as const;

/** First match wins: a Deployable is also an am4 technology element, a BPMN process also an am4 process. */
export const HOME_CLASSES: readonly (readonly [Home, readonly string[]])[] = [
	["fact", ["aisep:TestResult", "am4:Assessment"]],
	["GateRelease", ["aisep:Deployable"]],
	["GateMerge", ["aisep:TestCase", "aisep:CodeLocation"]],
	["GateRequirements", ["am4:Requirement", "am4:Goal", "am4:Outcome", "am4:Driver"]],
	[
		"GateDesign",
		[
			"bpmn:BaseElement",
			"uml:Element",
			"ddd:Aggregate",
			"ddd:Entity",
			"ddd:ValueObject",
			"ddd:ReadModel",
			"ddd:DomainEvent",
			"ddd:Command",
			"ddd:DomainService",
			"ddd:ApplicationService",
			"ddd:Policy",
		],
	],
	[
		"GateArchitecture",
		[
			"am4:ApplicationDomainElement",
			"am4:TechnologyDomainElement",
			"am4:BusinessDomainElement",
			"am4:CommonDomainElement",
			"am4:StrategyElement",
			"am4:ImplementationAndMigrationDomainElement",
			"ad:Decision",
			"ddd:ContextMap",
			"ddd:Team",
			"c4:Person",
			"c4:SoftwareSystem",
			"c4:Container",
			"c4:Component",
		],
	],
];

function expand(curie: string): Iri {
	const [prefix, local] = curie.split(":") as [keyof typeof NS, string];
	return NS[prefix] + local;
}

/** A SELECT the caller decides approvals on: a part of it is no answer. */
function completeSelect(result: QueryResult): SelectResult {
	const select = asSelect(result);
	if (select.truncated) {
		throw new AisepToolError("RESULT_TRUNCATED", `the server truncated the result at ${select.rows.length} rows`, false);
	}
	return select;
}

/** Every (element, class) pair over the classes above, subclasses included (a model's own subclass counts too). */
export const GATE_SCOPE_QUERY = `${Object.entries(NS).map(([p, iri]) => `PREFIX ${p}: <${iri}>`).join("\n")}
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT DISTINCT ?element ?class WHERE {
  VALUES ?class { ${HOME_CLASSES.flatMap(([, classes]) => classes).join(" ")} }
  ?type rdfs:subClassOf* ?class .
  ?element a ?type ; arch:inModel ?model .
}`;

export const GATE_SCOPE_OPTIONS = { limit: QUERY_LIMIT_MAX };

/** element -> its one home; an element in none of the classes is absent. */
export function homesFromRows(result: QueryResult): Map<Iri, Home> {
	const select = completeSelect(result);
	const classes = new Map<Iri, Set<Iri>>();
	for (const row of select.rows) {
		classes.set(row.element.value, (classes.get(row.element.value) ?? new Set()).add(row.class.value));
	}
	const homes = new Map<Iri, Home>();
	for (const [element, of] of classes) {
		const home = HOME_CLASSES.find(([, list]) => list.some((c) => of.has(expand(c))))?.[0];
		if (home) homes.set(element, home);
	}
	return homes;
}

export interface GateItems {
	/** Ticked by default at this gate. */
	preselected: DiffItem[];
	/** Offered, not ticked. */
	others: DiffItem[];
	/** Approved on main and changed here: the merge check wants a new approval of exactly these. */
	reapprove: ReadonlySet<Iri>;
	/** Never offered: facts, and release versions (the release gate's). */
	facts: DiffItem[];
	versions: DiffItem[];
}

/**
 * A changed element that is Approved on main is ticked at its own gate, at the design gate (a high-risk design review
 * approves exactly the changed approved elements), and, when it is a fact or of no known kind, at every gate: otherwise
 * the merge check would refuse a change nobody could have ticked. A release version is never offered here, approved or
 * not: the derived state cannot tell a content gate's approval from a release, and a changed version is a new version.
 */
export function itemsAtGate(
	items: readonly DiffItem[],
	gate: GateId,
	homes: ReadonlyMap<Iri, Home>,
	approvedOnMain: ReadonlySet<Iri>,
): GateItems {
	const out = { preselected: [] as DiffItem[], others: [] as DiffItem[], facts: [] as DiffItem[], versions: [] as DiffItem[] };
	const reapprove = new Set<Iri>();
	for (const item of items) {
		const home = homes.get(item.iri);
		if (home === "GateRelease") {
			out.versions.push(item);
		} else if (approvedOnMain.has(item.iri)) {
			reapprove.add(item.iri);
			const everywhere = home === undefined || home === "fact" || gate === "GateDesign";
			(home === gate || everywhere ? out.preselected : out.others).push(item);
		} else if (home === "fact") {
			out.facts.push(item);
		} else {
			(home === gate ? out.preselected : out.others).push(item);
		}
	}
	return { ...out, reapprove };
}

/** The release versions of R (§5.9 release gate): one is approved, never the model around it. */
export const RELEASE_VERSIONS_QUERY = `PREFIX aisep: <${NS.aisep}>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX owl: <http://www.w3.org/2002/07/owl#>
SELECT DISTINCT ?version ?prefLabel ?model ?packageUrl WHERE {
  ?type rdfs:subClassOf* aisep:Deployable .
  ?version a ?type ; arch:inModel ?model ; skos:prefLabel ?prefLabel ; aisep:packageUrl ?packageUrl .
  FILTER(lang(?prefLabel) = "zh")
  FILTER NOT EXISTS { ?version owl:deprecated true }
}`;

/**
 * What the release gate decided, per element named in a record. The derived arch:approvalState is not asked: a content
 * gate (or a record on the whole model) must neither make a version count as released nor undo a release.
 */
export const RELEASE_DECISIONS_QUERY = `PREFIX aisep: <${NS.aisep}>
PREFIX prov: <http://www.w3.org/ns/prov#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT DISTINCT ?record ?version ?decision ?time WHERE {
  ?type rdfs:subClassOf* aisep:ApprovalRecord .
  ?record a ?type ; aisep:gate aisep:GateRelease ; aisep:approves ?version ;
    aisep:decision ?decision ; prov:generatedAtTime ?time .
}`;

export type VersionState = "Proposed" | "Approved" | "Rejected";

export interface ReleaseVersion {
	iri: Iri;
	label: string;
	/** The arch:Model IRI. */
	model: Iri;
	packageUrl: string;
	/** The latest release-gate record that names this version; none = Proposed. */
	state: VersionState;
}

const DECISION_STATE: Record<string, VersionState> = {
	[`${NS.aisep}DecisionApproved`]: "Approved",
	[`${NS.aisep}DecisionRejected`]: "Rejected",
};

/** xsd:dateTime -> epoch ms; one without a time zone is UTC, as the server reads it (aisep derive_approval_state). */
function instant(lexical: string): number {
	const ms = Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(lexical) ? lexical : `${lexical}Z`);
	if (Number.isNaN(ms)) throw new AisepToolError("BAD_TIME", `approval time ${lexical} cannot be read`, false);
	return ms;
}

function latestDecisions(result: QueryResult): Map<Iri, VersionState> {
	const latest = new Map<Iri, { at: number; state: VersionState }>();
	for (const row of completeSelect(result).rows) {
		const at = instant(row.time.value);
		const state = DECISION_STATE[row.decision.value] ?? "Proposed";
		const known = latest.get(row.version.value);
		if (!known || at > known.at) latest.set(row.version.value, { at, state });
		// Two decisions at one instant decide nothing (the server's rule; its gate reports them as ambiguous).
		else if (at === known.at && state !== known.state) known.state = "Proposed";
	}
	return new Map([...latest].map(([iri, { state }]) => [iri, state]));
}

export function releaseVersions(versions: QueryResult, decisions: QueryResult): ReleaseVersion[] {
	const states = latestDecisions(decisions);
	return completeSelect(versions)
		.rows.map((row) => ({
			iri: row.version.value,
			label: row.prefLabel.value,
			model: row.model.value,
			packageUrl: row.packageUrl.value,
			state: states.get(row.version.value) ?? "Proposed",
		}))
		.sort((a, b) => a.packageUrl.localeCompare(b.packageUrl, "en", { numeric: true }));
}
