// What a gate decides on (aisep models/workbench :reqApproveRelease): a content gate preselects its own elements, the
// release gate one version. The answers in fixtures/gate-scope-recorded.json were recorded from the aisep server's
// library (199738e) on a throwaway repository with made-up content and a made-up approver; `queries` is the text each
// answer was recorded for. The release-gate rule itself is also run as SPARQL below.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Store as OxStore } from "oxigraph";
import { afterEach, describe, expect, it } from "vitest";
import { APPROVED_MODELS_QUERY, APPROVERS_QUERY, AisepGatePage, NOT_APPROVABLE_QUERY } from "./AisepGatePage";
import { AisepWorkbenchPage } from "./AisepWorkbenchPage";
import { AISEP_NS, APPROVAL_COVERAGE_QUERY, APPROVAL_RECORDS_QUERY } from "./data/approval-progress";
import {
	APPROVED_QUERY,
	AisepToolError,
	PENDING_QUERY,
	asSelect,
	iriColumn,
	type AisepModelClient,
	type ApprovalInput,
	type ApprovalResult,
	type BranchesResult,
	type DiffItem,
	type DiffResult,
	type GateId,
	type GateResult,
	type QueryResult,
} from "./data/client";
import { fixtureClient } from "./data/fixture-client";
import recorded from "./data/fixtures/gate-scope-recorded.json";
import {
	GATE_SCOPE_QUERY,
	RELEASE_DECISIONS_QUERY,
	RELEASE_VERSIONS_QUERY,
	homesFromRows,
	itemsAtGate,
	releaseVersions,
} from "./data/gate-scope";
import { aisepCatalogs } from "./i18n";

const en = aisepCatalogs.en;
const P = "https://aisep.example/model/procurement/";
const APPROVER = "样例批准人（假）";
const V10 = /^报价审批样例 1\.0/;
const V11 = /^报价审批样例 1\.1/;

interface Scenario {
	branch: string;
	diff: DiffResult;
	gate: GateResult;
	branches: BranchesResult;
	queries: Record<string, QueryResult | { error: string }>;
}
const scenarios = recorded.scenarios as unknown as Record<keyof typeof recorded.scenarios, Scenario>;
type Key = keyof typeof scenarios;

const QUERIES: Record<keyof typeof recorded.queries, string> = {
	APPROVERS_QUERY,
	NOT_APPROVABLE_QUERY,
	APPROVED_MODELS_QUERY,
	GATE_SCOPE_QUERY,
	RELEASE_VERSIONS_QUERY,
	RELEASE_DECISIONS_QUERY,
	APPROVAL_RECORDS_QUERY,
	APPROVED_QUERY,
	PENDING_QUERY,
};
const nameOf = new Map(Object.entries(QUERIES).map(([name, text]) => [text, name as keyof typeof QUERIES]));

type Override = (name: keyof typeof QUERIES, answer: QueryResult) => QueryResult | Promise<QueryResult>;

/** Answers from the recording; approvals stay in `sent`. */
function replay(key: Key, override: Override = (_, answer) => answer) {
	const scenario = scenarios[key];
	const sent: ApprovalInput[] = [];
	const client: AisepModelClient = {
		...fixtureClient,
		findings: () => fixtureClient.findings(),
		diff: async () => scenario.diff,
		gate: async () => scenario.gate,
		branches: async () => scenario.branches,
		query: async (sparql: string, target: { ref?: string } = {}) => {
			const name = nameOf.get(sparql);
			if (!name) throw new Error(`unexpected query ${sparql}`);
			const answer = scenario.queries[`${name}|${target.ref ?? ""}`];
			if (!answer || "error" in answer) throw new AisepToolError(answer?.error ?? "REF_NOT_FOUND", `${name} ${target.ref}`, false);
			return override(name, answer);
		},
		recordApproval: async (input: ApprovalInput) => {
			sent.push(input);
			return {
				approval: { iri: `${P}approval-sample`, file: "models/procurement/governance/approval-sample.ttl" },
				evidence: input.headCommit,
				commit: "0".repeat(40),
				branch: input.branch,
				duplicate: false,
				gate: scenario.gate,
				derivedApprovalState: [],
				findings: [],
			} as unknown as ApprovalResult;
		},
	};
	return { client, sent };
}

function page(children: React.ReactNode) {
	return render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>,
	);
}

async function open(key: Key, override?: Override) {
	const { client, sent } = replay(key, override);
	page(<AisepGatePage branch={scenarios[key].branch} client={client} />);
	const region = await screen.findByRole("region", { name: en["gate.approval.title"] });
	return { region, sent };
}
async function openForm(key: Key, override?: Override) {
	const opened = await open(key, override);
	await within(opened.region).findByRole("button", { name: en["gate.approval.approve"] });
	return opened;
}

async function pick(region: HTMLElement, label: string, option: string) {
	await userEvent.click(await within(region).findByRole("combobox", { name: label }));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}
const pickGate = (region: HTMLElement, gate: GateId) => pick(region, en["gate.approval.gate"], en[`gate.gates.${gate}`]);
const pickModel = (region: HTMLElement) => pick(region, en["gate.approval.model"], "procurement");
const pickApprover = (region: HTMLElement) => pick(region, en["gate.approval.approver"], APPROVER);

const local = (iri: string) => iri.slice(P.length);
const titled = (region: HTMLElement, checked: boolean) =>
	within(region)
		.queryAllByRole("checkbox", { checked })
		.map((box) => local(box.closest("label")?.title ?? ""))
		.sort();
const ticked = (region: HTMLElement) => titled(region, true);
const offered = (region: HTMLElement) => [...titled(region, true), ...titled(region, false)].sort();

async function press(region: HTMLElement, sent: ApprovalInput[], decision: "approve" | "reject") {
	const button = within(region).getByRole("button", { name: en[`gate.approval.${decision}`] });
	await waitFor(() => expect(button).toBeEnabled());
	await userEvent.click(button);
	await waitFor(() => expect(sent).toHaveLength(1));
	return { gate: sent[0].gate, decision: sent[0].decision, approves: sent[0].approves.map(local).sort() };
}
/** Both buttons stay off once everything the form waits for has had time to arrive. */
async function expectNoDecision(region: HTMLElement) {
	await new Promise((resolve) => setTimeout(resolve, 200));
	for (const name of [en["gate.approval.approve"], en["gate.approval.reject"]]) {
		expect(within(region).getByRole("button", { name })).toBeDisabled();
	}
}
const text = (key: keyof typeof en, values: Record<string, string>) =>
	Object.entries(values).reduce((out, [name, value]) => out.replace(`{{${name}}}`, value), en[key] as string);
const withRows = (answer: QueryResult, rows: unknown[]) => ({ ...answer, rows }) as QueryResult;
const iri = (value: string) => ({ type: "iri" as const, value });

afterEach(cleanup);

it("asks exactly the queries the recording answers", () => {
	expect(recorded.queries).toEqual(QUERIES);
});

describe("a content gate preselects its own elements", () => {
	it.each([
		["GateRequirements", ["acSample", "goalSample", "reqSample"]],
		["GateArchitecture", ["appSample", "auditTrail", "wpSample"]],
		["GateDesign", ["auditTrail"]],
		["GateMerge", ["codeSample", "tcSample"]],
	] as const)("%s ticks and sends only its own", async (gate, want) => {
		const { region, sent } = await openForm("content");
		await pickGate(region, gate);
		expect(ticked(region)).toEqual(want);
		await pickApprover(region);
		expect(await press(region, sent, "approve")).toEqual({ gate, decision: "Approved", approves: want });
	});

	it.each([
		["Goal", "GateRequirements"],
		["Outcome", "GateRequirements"],
		["Driver", "GateRequirements"],
		["Requirement", "GateRequirements"],
		["Assessment", "fact"],
		["WorkPackage", undefined],
	])("am4:%s alone belongs to %s", (type, home) => {
		const rows = [{ element: iri(`${P}x`), class: iri(`https://meta.linked.archi/archimate4/onto#${type}`) }];
		expect(homesFromRows({ kind: "select", variables: [], rows, truncated: false } as unknown as QueryResult).get(`${P}x`)).toBe(home);
	});

	it.each(["GateRequirements", "GateArchitecture", "GateDesign", "GateMerge"] as const)(
		"offers no checkbox for facts and versions at %s, and says why",
		async (gate) => {
			const { region } = await openForm("content");
			await pickGate(region, gate);
			expect(offered(region)).toEqual(
				["acSample", "appSample", "auditTrail", "codeSample", "goalSample", "reqSample", "tcSample", "wpSample"].sort(),
			);
			const notes = within(region).getAllByRole("note").map((note) => note.textContent).join("\n");
			expect(notes).toContain("样例测试结果 trSample1");
			expect(notes).toContain("样例反馈：十万偏高");
			expect(notes).toContain("报价审批样例 1.0");
			expect(notes).toContain("报价审批样例 1.1");
		},
	);

	it("marks the element main already approved and this branch changed", async () => {
		const { region } = await openForm("content");
		const label = region.querySelector(`label[title="${P}auditTrail"]`);
		expect(label).toHaveTextContent(en["gate.approval.reapprove"]);
		expect(region.querySelector(`label[title="${P}appSample"]`)).not.toHaveTextContent(en["gate.approval.reapprove"]);
	});

	it("does not carry a manual tick to another gate", async () => {
		const { region } = await openForm("content");
		await userEvent.click(within(region).getByRole("checkbox", { name: "样例测试用例" }));
		expect(ticked(region)).toContain("tcSample");
		await pickGate(region, "GateArchitecture");
		expect(ticked(region)).toEqual(["appSample", "auditTrail", "wpSample"]);
	});

	describe("the gate the form starts at", () => {
		const { diff } = scenarios.content;
		const head = diff.head.kind === "ref" ? diff.head.commit : "";
		const OF: Partial<Record<GateId, string[]>> = {
			GateRequirements: ["acSample", "goalSample", "reqSample"],
			GateArchitecture: ["appSample", "auditTrail", "wpSample"],
			GateDesign: ["auditTrail"],
			GateMerge: ["codeSample", "tcSample"],
		};
		/** The page on "content" when its head is the last of these approval commits (oldest first), the content below. */
		async function openAfter(approved: GateId[], override?: Override) {
			const { client, sent } = replay("content", override);
			const { query } = client;
			const record = (n: number) => iri(`${P}approval-${n}`);
			const select = (rows: unknown[]) => ({ kind: "select", variables: [], rows, truncated: false }) as unknown as QueryResult;
			client.query = async (sparql, target, options) => {
				if (sparql === APPROVAL_COVERAGE_QUERY) {
					return select(
						approved.flatMap((gate, n) =>
							(OF[gate] ?? []).map((name) => ({ record: record(n), gate: iri(AISEP_NS + gate), element: iri(P + name) })),
						),
					);
				}
				const back = target?.ref?.startsWith(`${head}~`) ? target.ref.slice(head.length + 1) : undefined;
				if (sparql !== APPROVAL_RECORDS_QUERY || back === undefined) return query(sparql, target, options);
				if (back.includes("^") || Number(back) > approved.length) throw new AisepToolError("REF_NOT_FOUND", back, false);
				const decision = iri(`${AISEP_NS}DecisionApproved`);
				return select(approved.slice(0, approved.length - Number(back)).map((_, n) => ({ record: record(n), decision })));
			};
			client.diff = async (input) => {
				if (input.base === undefined) return diff;
				const zero = { added: 0, modified: 0, removed: 0 };
				return { ...diff, counts: { element: zero, relationship: zero, view: zero, governance: { ...zero, added: 1 }, schema: zero, other: zero } };
			};
			page(<AisepGatePage branch={scenarios.content.branch} client={client} />);
			const region = await screen.findByRole("region", { name: en["gate.approval.title"] });
			const gate = await within(region).findByRole("combobox", { name: en["gate.approval.gate"] });
			return { region, gate, sent };
		}

		it.each([
			["the first with something to approve", [], "GateRequirements"],
			["the next one once that is approved", ["GateRequirements"], "GateArchitecture"],
			["not the newest approval's next: an earlier one left out comes first", ["GateArchitecture"], "GateRequirements"],
			["the last used once all are approved", ["GateRequirements", "GateMerge", "GateArchitecture", "GateDesign"], "GateDesign"],
		] as const)("is %s, again after a reload", async (_, approved, want) => {
			for (let visit = 0; visit < 2; visit++) {
				const { region, gate } = await openAfter([...approved]);
				await waitFor(() => expect(gate).toHaveTextContent(en[`gate.gates.${want}`]));
				expect(ticked(region)).toEqual(OF[want]);
				cleanup();
			}
		});

		it("is none when no gate has anything to approve: nothing is ticked or offered and the buttons stay off", async () => {
			// Elements of no known kind have no gate of their own.
			const { region, gate } = await openAfter([], (name, answer) =>
				name === "GATE_SCOPE_QUERY" || name === "APPROVED_QUERY" ? withRows(answer, []) : answer,
			);
			await waitFor(() => expect(gate).toHaveTextContent(en["gate.approval.gatePlaceholder"]));
			expect(offered(region)).toEqual([]);
			await pickApprover(region);
			await expectNoDecision(region);
		});
	});

	it("says so when the gate has nothing to approve", async () => {
		const { region } = await openForm("content", (name, answer) => (name === "APPROVED_QUERY" ? withRows(answer, []) : answer));
		await pickGate(region, "GateDesign");
		expect(within(region).getByText(text("gate.approval.gateNone", { gate: en["gate.gates.GateDesign"] }))).toBeInTheDocument();
		await pickApprover(region);
		await expectNoDecision(region);
	});

	it("offers an approved fact that was changed at every gate, or nobody could satisfy the merge check", () => {
		const changed = { iri: `${P}trSample1`, kind: "element", change: "modified", types: [], files: { base: [], head: [] } } as DiffItem;
		const { diff, queries } = scenarios.content;
		const head = diff.head.kind === "ref" ? diff.head.commit : "";
		const homes = homesFromRows(queries[`GATE_SCOPE_QUERY|${head}`] as QueryResult);
		for (const gate of ["GateRequirements", "GateArchitecture", "GateDesign", "GateMerge"] as const) {
			expect(itemsAtGate([changed], gate, homes, new Set([changed.iri])).preselected).toEqual([changed]);
			expect(itemsAtGate([changed], gate, homes, new Set()).facts).toEqual([changed]);
			// an approved element whose home is unknown, too
			expect(itemsAtGate([changed], gate, new Map(), new Set([changed.iri])).preselected).toEqual([changed]);
		}
	});

	it.each(["GateArchitecture", "GateDesign"] as const)("never offers an approved version that was changed at %s: register a new one", async (gate) => {
		const { region } = await openForm("content", (name, answer) =>
			name === "APPROVED_QUERY" ? withRows(answer, [...asSelect(answer).rows, { element: iri(`${P}verSample10`) }]) : answer,
		);
		await pickGate(region, gate);
		expect(offered(region)).not.toContain("verSample10");
		expect(within(region).getByText(text("gate.approval.versionsChanged", { items: "报价审批样例 1.0" }))).toBeInTheDocument();
	});

	it.each(["GATE_SCOPE_QUERY", "APPROVED_QUERY"] as const)("approves nothing while %s cannot be read whole", async (broken) => {
		const { region } = await open("content", (name, answer) => (name === broken ? ({ ...answer, truncated: true } as QueryResult) : answer));
		expect(await within(region).findByRole("alert")).toHaveTextContent(text("gate.approval.notApprovableFailed", { message: "" }).trim());
		expect(within(region).queryByRole("button")).toBeNull();
		expect(within(region).queryByRole("checkbox")).toBeNull();
	});

	it("approves nothing while the ownership has not arrived", async () => {
		const { region } = await open("content", (name, answer) => (name === "GATE_SCOPE_QUERY" ? new Promise(() => {}) : answer));
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(within(region).getByRole("status")).toHaveTextContent(en["section.loading"]);
		expect(within(region).queryByRole("button")).toBeNull();
	});
});

describe("the release gate approves one version", () => {
	it("preselects none, and decides nothing until one is picked", async () => {
		const { region } = await openForm("release11");
		await pickModel(region);
		await pickApprover(region);
		expect(within(region).getAllByRole("radio")).toHaveLength(3);
		expect(within(region).queryAllByRole("radio", { checked: true })).toHaveLength(0);
		await expectNoDecision(region);
	});

	it("does not preselect the only version either", async () => {
		const { region } = await openForm("release11", (name, answer) =>
			name === "RELEASE_VERSIONS_QUERY" ? withRows(answer, asSelect(answer).rows.filter((row) => row.version.value.endsWith("11"))) : answer,
		);
		await pickModel(region);
		await pickApprover(region);
		expect(within(region).getByRole("radio")).not.toBeChecked();
		await expectNoDecision(region);
	});

	it("shows the package URL and state, and does not let an approved version be picked", async () => {
		const { region } = await openForm("release11");
		await pickModel(region);
		const approved = within(region).getByRole("radio", { name: V10 });
		expect(approved).toBeDisabled();
		expect(approved).toHaveAccessibleName(expect.stringContaining("pkg:generic/quote-sample@1.0"));
		expect(approved).toHaveAccessibleName(expect.stringContaining(en["gate.approval.version.Approved"]));
		await userEvent.click(approved);
		expect(approved).not.toBeChecked();
		expect(within(region).getByRole("radio", { name: V11 })).toHaveAccessibleName(
			expect.stringContaining(en["gate.approval.version.Proposed"]),
		);
	});

	it.each([
		["approve", "Approved"],
		["reject", "Rejected"],
	] as const)("%ss only the picked version", async (button, decision) => {
		const { region, sent } = await openForm("release11");
		await pickModel(region);
		await pickApprover(region);
		await userEvent.click(within(region).getByRole("radio", { name: V11 }));
		expect(
			within(region).getByText(
				text("gate.approval.releaseApproves", {
					version: "报价审批样例 1.1",
					packageUrl: "pkg:generic/quote-sample@1.1",
					model: "procurement",
					approver: APPROVER,
				}),
			),
		).toBeInTheDocument();
		expect(await press(region, sent, button)).toEqual({ gate: "GateRelease", decision, approves: ["verSample11"] });
	});

	it("lets a rejected version be approved again", async () => {
		const { region, sent } = await openForm("release11again");
		await pickModel(region);
		await pickApprover(region);
		const rejected = within(region).getByRole("radio", { name: V11 });
		expect(rejected).toHaveAccessibleName(expect.stringContaining(en["gate.approval.version.Rejected"]));
		await userEvent.click(rejected);
		expect(await press(region, sent, "approve")).toEqual({ gate: "GateRelease", decision: "Approved", approves: ["verSample11"] });
	});

	it("goes by the release gate's records: a content gate neither releases a version nor undoes a release", async () => {
		// Recorded after an architecture gate approved 1.1 and rejected 1.0: the derived states are the other way round.
		const derived = iriColumn(scenarios.releaseCrossed.queries["APPROVED_QUERY|refs/remotes/origin/main"] as QueryResult, "element");
		expect(derived).toContain(`${P}verSample11`);
		expect(derived).not.toContain(`${P}verSample10`);
		const { region, sent } = await openForm("releaseCrossed");
		await pickModel(region);
		await pickApprover(region);
		expect(within(region).getByRole("radio", { name: V10 })).toBeDisabled();
		await userEvent.click(within(region).getByRole("radio", { name: V11 }));
		expect(await press(region, sent, "approve")).toEqual({ gate: "GateRelease", decision: "Approved", approves: ["verSample11"] });
	});

	it("says why a model without a version cannot be released, and does not fall back to the whole model", async () => {
		const { region, sent } = await openForm("release11", (name, answer) =>
			name === "RELEASE_VERSIONS_QUERY" ? withRows(answer, []) : answer,
		);
		await pickModel(region);
		await pickApprover(region);
		expect(within(region).getByText(text("gate.approval.releaseNoVersions", { model: "procurement" }))).toBeInTheDocument();
		await expectNoDecision(region);
		expect(sent).toEqual([]);
	});

	it("forgets the picked version when another model is picked", async () => {
		const W = "https://aisep.example/model/workbench/";
		const { region } = await openForm("release11", (name, answer) =>
			name === "APPROVERS_QUERY"
				? withRows(answer, [
						...asSelect(answer).rows,
						{ approver: iri(`${W}lead`), prefLabel: { type: "literal", value: "样例负责人（假）", lang: "zh" }, model: iri(W) },
					])
				: answer,
		);
		await pickModel(region);
		await userEvent.click(within(region).getByRole("radio", { name: V11 }));
		await pick(region, en["gate.approval.model"], "workbench");
		expect(within(region).queryByRole("radio")).toBeNull();
		await pickModel(region);
		expect(within(region).queryAllByRole("radio", { checked: true })).toHaveLength(0);
	});

	it("releases a version of a model whose root is its own (ADR-036): the slug in the dropdown, the model's IRI to match", async () => {
		const R = "https://example.org/arch/procurement/";
		const { region, sent } = await openForm("release11", (_, answer) =>
			JSON.parse(JSON.stringify(answer).replaceAll(P, R)) as QueryResult,
		);
		await pickModel(region);
		await pickApprover(region);
		await userEvent.click(within(region).getByRole("radio", { name: V11 }));
		await press(region, sent, "approve");
		expect(sent[0].approves).toEqual([`${R}verSample11`]);
	});

	it("decides nothing when an approver's model is not a model IRI, instead of dropping the model", async () => {
		const { region } = await open("release11", (name, answer) =>
			name === "APPROVERS_QUERY"
				? withRows(answer, [...asSelect(answer).rows, { approver: iri("https://example.org/a#x"), prefLabel: { type: "literal", value: "样例（假）", lang: "zh" }, model: iri("https://example.org/a#m") }])
				: answer,
		);
		expect(await within(region).findByRole("alert")).toBeInTheDocument();
		expect(within(region).queryByRole("button")).toBeNull();
	});

	it("lets no other version be picked once one is recorded", async () => {
		const { region, sent } = await openForm("release11");
		await pickModel(region);
		await pickApprover(region);
		await userEvent.click(within(region).getByRole("radio", { name: V11 }));
		await press(region, sent, "approve");
		for (const radio of within(region).getAllByRole("radio")) expect(radio).toBeDisabled();
	});

	it.each(["RELEASE_VERSIONS_QUERY", "RELEASE_DECISIONS_QUERY"] as const)("decides nothing while %s cannot be read whole", async (broken) => {
		const { region } = await open("release11", (name, answer) => (name === broken ? ({ ...answer, truncated: true } as QueryResult) : answer));
		expect(await within(region).findByRole("alert")).toHaveTextContent(text("gate.approval.releaseVersionsFailed", { message: "" }).trim());
		expect(within(region).queryByRole("button")).toBeNull();
	});
});

it("decides nothing while the release decisions have not arrived", async () => {
	const { region } = await open("release11", (name, answer) => (name === "RELEASE_DECISIONS_QUERY" ? new Promise(() => {}) : answer));
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(within(region).getByRole("status")).toHaveTextContent(en["section.loading"]);
	expect(within(region).queryByRole("button")).toBeNull();
});

describe("the release gate's queries, run as SPARQL", () => {
	const PREFIXES = `@prefix arch: <https://meta.linked.archi/core#> .
		@prefix aisep: <https://aisep.example/ont/aisep#> .
		@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
		@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
		@prefix owl: <http://www.w3.org/2002/07/owl#> .
		@prefix prov: <http://www.w3.org/ns/prov#> .
		@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
		@prefix : <${P}> .
		:Image rdfs:subClassOf aisep:Deployable . :Signed rdfs:subClassOf aisep:ApprovalRecord .
	`;
	const version = (name: string, n: string, extra = "") =>
		`:${name} a aisep:Deployable ; arch:inModel <${P}> ; skos:prefLabel "${n}"@zh, "${n}"@en ; aisep:packageUrl "pkg:generic/x@${n}" ${extra} .`;
	const record = (name: string, gate: string, decision: string, time: string, approves: string, type = "aisep:ApprovalRecord") =>
		`:${name} a ${type} ; aisep:gate aisep:${gate} ; aisep:decision aisep:${decision} ; aisep:approves ${approves} ;
			prov:generatedAtTime "${time}"^^xsd:dateTime .`;
	function run(sparql: string, turtle: string): QueryResult {
		const store = new OxStore();
		store.load(PREFIXES + turtle, { format: "text/turtle" });
		// The server's own prefix table (aisep core.NS), as in AisepGatePage.test.tsx.
		const server = "PREFIX arch: <https://meta.linked.archi/core#>\nPREFIX skos: <http://www.w3.org/2004/02/skos/core#>\n";
		const bindings = store.query(server + sparql, { use_default_graph_as_union: true }) as Map<string, { termType: string; value: string }>[];
		const rows = bindings.map((binding) =>
			Object.fromEntries([...binding].map(([name, term]) => [name, { type: term.termType === "NamedNode" ? "iri" : "literal", value: term.value }])),
		);
		return { kind: "select", variables: [], rows, truncated: false } as unknown as QueryResult;
	}
	const states = (turtle: string) =>
		Object.fromEntries(
			releaseVersions(run(RELEASE_VERSIONS_QUERY, turtle), run(RELEASE_DECISIONS_QUERY, turtle)).map((v) => [local(v.iri), v.state]),
		);

	it("lists the versions of the model once each, in version order, without deprecated ones", () => {
		const found = run(
			RELEASE_VERSIONS_QUERY,
			[
				version("v10", "1.10"),
				version("v2", "1.2", "; a :Image"),
				version("old", "0.9", "; owl:deprecated true"),
				`:app a arch:Element ; arch:inModel <${P}> ; skos:prefLabel "x"@zh .`,
			].join("\n"),
		);
		expect(releaseVersions(found, run(RELEASE_DECISIONS_QUERY, "")).map((v) => v.packageUrl)).toEqual([
			"pkg:generic/x@1.2",
			"pkg:generic/x@1.10",
		]);
	});

	it.each([
		["no record at all", "Proposed", ""],
		["a content gate approved it", "Proposed", record("r", "GateArchitecture", "DecisionApproved", "2026-11-20T00:00:00Z", ":v")],
		["the whole model was released", "Proposed", record("r", "GateRelease", "DecisionApproved", "2026-11-20T00:00:00Z", `<${P}>`)],
		["another version was released", "Proposed", record("r", "GateRelease", "DecisionApproved", "2026-11-20T00:00:00Z", ":w")],
		["it was released", "Approved", record("r", "GateRelease", "DecisionApproved", "2026-11-20T00:00:00Z", ":w , :v")],
		["it was released by a subclass of record", "Approved", record("r", "GateRelease", "DecisionApproved", "2026-11-20T00:00:00Z", ":v", ":Signed")],
		[
			"a content gate rejected it after the release",
			"Approved",
			record("r", "GateRelease", "DecisionApproved", "2026-11-20T00:00:00Z", ":v") + record("s", "GateDesign", "DecisionRejected", "2026-11-21T00:00:00Z", ":v"),
		],
		[
			"a later release record rejects it",
			"Rejected",
			record("r", "GateRelease", "DecisionApproved", "2026-11-20T00:00:00Z", ":v") + record("s", "GateRelease", "DecisionRejected", "2026-11-21T00:00:00Z", ":v"),
		],
		[
			"a later release record approves it",
			"Approved",
			record("a", "GateRelease", "DecisionApproved", "2026-11-21T00:00:00Z", ":v") + record("z", "GateRelease", "DecisionRejected", "2026-11-20T00:00:00Z", ":v"),
		],
		[
			"the later one is later in UTC only",
			"Approved",
			record("a", "GateRelease", "DecisionApproved", "2026-11-20T05:00:00Z", ":v") + record("z", "GateRelease", "DecisionRejected", "2026-11-20T12:00:00+08:00", ":v"),
		],
		[
			"a time without a zone is UTC",
			"Approved",
			record("a", "GateRelease", "DecisionApproved", "2026-11-20T05:00:00", ":v") + record("z", "GateRelease", "DecisionRejected", "2026-11-20T04:59:59Z", ":v"),
		],
		[
			"two at one instant disagree",
			"Proposed",
			record("a", "GateRelease", "DecisionApproved", "2026-11-20T05:00:00Z", ":v") + record("z", "GateRelease", "DecisionRejected", "2026-11-20T05:00:00Z", ":v"),
		],
	])("%s: %s", (_, want, records) => {
		// The derived state says the opposite wherever it can.
		const derived = `:v arch:approvalState ${want === "Approved" ? "arch:Proposed" : "arch:Approved"} .`;
		expect(states([version("v", "1.0"), version("w", "1.1"), derived, records].join("\n")).v).toBe(want);
	});

	it("reads no state from a time it cannot read", () => {
		const bad = { record: iri(`${P}r`), version: iri(`${P}v`), decision: iri("https://aisep.example/ont/aisep#DecisionApproved"), time: { type: "literal", value: "yesterday" } };
		const answer = { kind: "select", variables: [], rows: [bad], truncated: false } as unknown as QueryResult;
		expect(() => releaseVersions(run(RELEASE_VERSIONS_QUERY, ""), answer)).toThrow(AisepToolError);
	});
});

describe("the pending gates on the home page", () => {
	const openHome = async (override?: Override) => {
		page(<AisepWorkbenchPage client={replay("release11", override).client} sessions={{ list: async () => [] }} />);
		return screen.findByRole("region", { name: en["section.gates.title"] });
	};
	const row = (region: HTMLElement, name: string) => region.querySelector(`li[title="${P}${name}"]`);

	it("names the gate each element waits for and leaves out facts", async () => {
		const region = await openHome();
		await waitFor(() => expect(row(region, "verSample11")).toHaveTextContent(en["section.gates.at.GateRelease"]));
		expect(row(region, "reqTwoLevelApproval")).toHaveTextContent(en["section.gates.at.GateRequirements"]);
		expect(row(region, "goalSample")).toHaveTextContent(en["section.gates.at.GateRequirements"]);
		expect(row(region, "quotation")).toHaveTextContent(en["section.gates.at.GateArchitecture"]);
		expect(row(region, "bpmnReview")).toHaveTextContent(en["section.gates.at.GateDesign"]);
		expect(row(region, "tcSample")).toHaveTextContent(en["section.gates.at.GateMerge"]);
		for (const fact of ["trSample1", "trSecondLevelApprovalRun1", "fbSample"]) expect(row(region, fact)).toBeNull();
	});

	it("says so when an element is in no gate's default scope", async () => {
		const region = await openHome((name, answer) => (name === "GATE_SCOPE_QUERY" ? withRows(answer, []) : answer));
		await waitFor(() => expect(row(region, "goalSample")).toHaveTextContent(en["section.gates.at.none"]));
	});

	it("keeps the whole list and says so when the ownership cannot be read", async () => {
		const region = await openHome((name, answer) => (name === "GATE_SCOPE_QUERY" ? ({ ...answer, truncated: true } as QueryResult) : answer));
		expect(await within(region).findByText(text("section.gates.homesUnknown", { message: "" }).trim(), { exact: false })).toBeInTheDocument();
		expect(row(region, "trSample1")).not.toBeNull();
		expect(row(region, "goalSample")).not.toHaveTextContent(en["section.gates.at.GateRequirements"]);
	});
});

// aisep #259: an elaboration added, removed, re-sourced or moved away makes its specification "modified" with
// aisep:Elaboration in changedPredicates. The items below have the shape model_diff (aisep 13a0b20, detail=items) gave
// on a throwaway repository: a removed elaboration keeps its base endpoints, a modified one its head endpoints, and a
// relationship has no label. auditTrail stands in for the specification: it is the element main approved here (the
// page does not look at the specification's type).
describe("a specification to approve again because its elaborations changed", () => {
	const ELAB = `${AISEP_NS}Elaboration`;
	const ARCH = "https://meta.linked.archi/core#";
	const SPEC = `${P}auditTrail`;
	const { diff } = scenarios.content;
	const elaboration = (
		local: string,
		change: DiffItem["change"],
		source: { iri: string; label?: string | null },
		more: Partial<DiffItem> = {},
	): DiffItem =>
		({
			iri: `${P}${local}`,
			kind: "relationship",
			change,
			types: [ELAB],
			label: null,
			files: { base: [], head: [] },
			source,
			target: { iri: SPEC, label: "审计轨迹（改名）" },
			...more,
		}) as unknown as DiffItem;
	const REQ_A = { iri: `${P}reqA`, label: "需求甲" };
	const REQ_B = { iri: `${P}reqB`, label: "需求乙" };
	/** The content branch, with the specification's changed predicates and extra relationships as given. */
	async function openWith(specPredicates: string[], extra: DiffItem[], gate?: GateId) {
		const { client } = replay("content");
		const items = (diff.items ?? []).map((item) => (item.iri === SPEC ? { ...item, changedPredicates: specPredicates } : item));
		client.diff = async () => ({ ...diff, items: [...items, ...extra] });
		page(<AisepGatePage branch={scenarios.content.branch} client={client} />);
		const region = await screen.findByRole("region", { name: en["gate.approval.title"] });
		await within(region).findByRole("button", { name: en["gate.approval.approve"] });
		if (gate) await pickGate(region, gate);
		return region;
	}
	/** The line right under an element's checkbox row, if there is one. */
	const noteOf = (region: HTMLElement, iri: string) => {
		const next = region.querySelector(`label[title="${iri}"]`)?.nextElementSibling;
		return next?.tagName === "P" ? next : null;
	};
	const one = (key: "added" | "removed" | "modified", source: string) =>
		text("gate.approval.elaboration.changed", { items: text(`gate.approval.elaboration.${key}`, { source }) });

	it("names the new source of a re-sourced elaboration (modified, head endpoints)", async () => {
		const region = await openWith([ELAB], [elaboration("elab1", "modified", REQ_B, { changedPredicates: [`${ARCH}source`] })]);
		expect(noteOf(region, SPEC)).toHaveTextContent(one("modified", "需求乙"));
	});

	it("names a second elaboration that was added, by the local name when its source has no label", async () => {
		const region = await openWith([ELAB], [elaboration("elab2", "added", { iri: `${P}reqB`, label: null })]);
		expect(noteOf(region, SPEC)).toHaveTextContent(one("added", "reqB"));
	});

	it("names the source of a removed elaboration (base endpoints)", async () => {
		const region = await openWith([ELAB], [elaboration("elab1", "removed", REQ_A)]);
		expect(noteOf(region, SPEC)).toHaveTextContent(one("removed", "需求甲"));
	});

	it("lists every elaboration that changed, the way the app's language writes a list", async () => {
		const region = await openWith([ELAB], [elaboration("elab1", "removed", REQ_A), elaboration("elab2", "added", REQ_B)]);
		const items = new Intl.ListFormat("en").format([
			text("gate.approval.elaboration.removed", { source: "需求甲" }),
			text("gate.approval.elaboration.added", { source: "需求乙" }),
		]);
		expect(noteOf(region, SPEC)).toHaveTextContent(text("gate.approval.elaboration.changed", { items }));
	});

	it("names an elaboration moved onto it from another specification", async () => {
		const region = await openWith([ELAB], [elaboration("elab1", "modified", REQ_A, { changedPredicates: [`${ARCH}target`] })]);
		expect(noteOf(region, SPEC)).toHaveTextContent(one("modified", "需求甲"));
	});

	it("says only that it changed when the elaboration moved away (its target is elsewhere now)", async () => {
		const moved = elaboration("elab1", "modified", REQ_A, {
			changedPredicates: [`${ARCH}target`],
			target: { iri: `${P}specY`, label: "规格Y" },
		});
		const region = await openWith([ELAB], [moved]);
		expect(noteOf(region, SPEC)).toHaveTextContent(en["gate.approval.elaboration.unknown"]);
	});

	it("leaves out an elaboration from this specification to another one (it is the source, not the target)", async () => {
		const outgoing = elaboration("elab3", "added", { iri: SPEC, label: "审计轨迹（改名）" }, { target: { iri: `${P}specY`, label: "规格Y" } });
		const region = await openWith([ELAB], [outgoing, elaboration("elab2", "added", REQ_B)]);
		expect(noteOf(region, SPEC)?.textContent).toBe(one("added", "需求乙"));
	});

	it("leaves out a relationship of another type and an elaboration that was only renamed", async () => {
		const association = elaboration("assoc1", "added", REQ_A, { types: ["https://meta.linked.archi/archimate4/onto#Association"] });
		const renamed = elaboration("elab1", "modified", REQ_A, { changedPredicates: ["http://www.w3.org/2004/02/skos/core#prefLabel"] });
		const region = await openWith([ELAB], [association, renamed, elaboration("elab2", "added", REQ_B)]);
		expect(noteOf(region, SPEC)).toHaveTextContent(one("added", "需求乙"));
		expect(noteOf(region, SPEC)).not.toHaveTextContent("需求甲");
	});

	it("names an elaboration whose type changed (it may have become one)", async () => {
		const region = await openWith([ELAB], [elaboration("elab1", "modified", REQ_A, { changedPredicates: ["http://www.w3.org/1999/02/22-rdf-syntax-ns#type"] })]);
		expect(noteOf(region, SPEC)).toHaveTextContent(one("modified", "需求甲"));
	});

	it.each(["GateArchitecture", "GateDesign", "GateRequirements"] as const)(
		"shows the line wherever the specification is offered (%s)",
		async (gate) => {
			const region = await openWith([ELAB], [elaboration("elab1", "removed", REQ_A)], gate);
			expect(noteOf(region, SPEC)).toHaveTextContent(one("removed", "需求甲"));
		},
	);

	it("adds nothing when the specification changed in other ways only", async () => {
		const region = await openWith(["http://www.w3.org/2004/02/skos/core#prefLabel"], [elaboration("elab1", "removed", REQ_A)]);
		expect(region.querySelector(`label[title="${SPEC}"]`)).toHaveTextContent(en["gate.approval.reapprove"]);
		expect(noteOf(region, SPEC)).toBeNull();
	});

	it.each(["GateArchitecture", "GateRequirements"] as const)("adds nothing to an element main did not approve (%s)", async (gate) => {
		const APP = `${P}appSample`;
		const { client } = replay("content");
		const items = (diff.items ?? []).map((item) =>
			item.iri === APP ? { ...item, change: "modified" as const, changedPredicates: [ELAB] } : item,
		);
		client.diff = async () => ({ ...diff, items: [...items, elaboration("elab1", "removed", REQ_A, { target: { iri: APP } })] });
		page(<AisepGatePage branch={scenarios.content.branch} client={client} />);
		const region = await screen.findByRole("region", { name: en["gate.approval.title"] });
		await within(region).findByRole("button", { name: en["gate.approval.approve"] });
		await pickGate(region, gate);
		expect(region.querySelector(`label[title="${APP}"]`)).not.toHaveTextContent(en["gate.approval.reapprove"]);
		expect(noteOf(region, APP)).toBeNull();
	});
});
