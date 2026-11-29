import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// The page is rendered without a router; the guard has its own test (AisepLayoutLeaveGuard.test.tsx). That the page
// mounts it, and when, is tested here by what it registers.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useBlocker: () => undefined,
}));

import { aoBridge } from "../lib/bridge";
import { AisepViewsPage } from "./AisepViewsPage";
import {
	AisepToolError,
	ELEMENTS_QUERY,
	type AisepModelClient,
	type QueryResult,
	type RenderedSvgView,
	type SetLayoutInput,
	type SetLayoutResult,
	type ViewsResult,
} from "./data/client";
import { fixtureClient } from "./data/fixture-client";
import layered from "./data/fixtures/view-procurement-layered.json";
import { layoutEtag } from "./data/layout";
import { aisepCatalogs } from "./i18n";

// ADR-032 P3 S4 (design §7): dragging, saving and the refusals, against view_set_layout's contract (design §3.1). The
// server here is a hand-made stub of that contract (layout.integration.test.ts runs the real one).
const en = aisepCatalogs.en;
const M = "https://aisep.example/model/procurement/";
const VIEW = `${M}view-quote-approval-app-usage`;
const BRANCH = "claude/layout";
const HEAD = "1cac09cbec36a695311081f4876677f73a41229c";
const ETAG = "a".repeat(64);
const LIST: ViewsResult = {
	models: [
		{
			model: M,
			slug: "procurement",
			label: "采购",
			views: [
				{
					iri: VIEW,
					label: "报价审批应用使用视图",
					notation: "archimate",
					viewpoint: "https://meta.linked.archi/archimate4/viewpoints#ApplicationUsageViewpoint",
					viewpointLabel: "Application Usage",
					memberCount: 3,
					render: { view: VIEW },
				},
			],
			projections: [],
		},
	],
	source: { repo: "/fixture/repo", ref: null, commit: null },
};
/** A boundary (not movable) and two elements; diagram origin at (20, 30). */
const HITS = [
	{ iri: `${M}procurementSystem`, kind: "boundary", x: 10, y: 10, width: 400, height: 300 },
	{ iri: `${M}quoteApp`, kind: "element", x: 40, y: 40, width: 120, height: 60 },
	{ iri: `${M}buyer`, kind: "element", x: 240, y: 40, width: 120, height: 60 },
];

function rendered(etag = ETAG): RenderedSvgView {
	return {
		...(layered as RenderedSvgView),
		hits: HITS,
		origin: { x: 20, y: 30 },
		layout: { path: "models/procurement/views/quote-approval-app-usage.layout.json", etag, source: "file" },
	};
}

const row = (iri: string, label: string) => ({
	element: { type: "iri" as const, value: `${M}${iri}` },
	prefLabel: { type: "literal" as const, value: label, lang: "zh" },
});
/** quoteApp has a label; buyer does not (its local name stands in). */
function rows(sparql: string): QueryResult {
	if (sparql === ELEMENTS_QUERY) {
		return { kind: "select", variables: ["element", "prefLabel"], truncated: false, rows: [row("quoteApp", "报价应用")] };
	}
	if (sparql.includes("aisep:ApprovalRecord")) {
		return { kind: "select", variables: ["record", "label", "commit"], truncated: false, rows: [
			{ record: { type: "iri", value: `${M}approval-1` }, label: { type: "literal", value: "架构基线" }, commit: { type: "literal", value: HEAD } },
		] };
	}
	return { kind: "select", variables: [], truncated: false, rows: [] };
}

function stub(setLayout: AisepModelClient["setLayout"], renders: RenderedSvgView[] = []) {
	const calls = { render: [] as unknown[], set: [] as SetLayoutInput[] };
	const client = Object.assign(Object.create(null) as AisepModelClient, {
		listViews: async () => LIST,
		renderView: async (input: unknown) => (calls.render.push(input), renders.shift() ?? rendered()),
		query: async (sparql: string) => rows(sparql),
		branches: async () => ({
			branches: [
				{ branch: "main", head: "a".repeat(40), remoteHead: null, unpushed: false, mergedIntoMain: true, hasModelChanges: false },
				{ branch: BRANCH, head: "b".repeat(40), remoteHead: null, unpushed: false, mergedIntoMain: false, hasModelChanges: true },
			],
			main: { ref: "refs/remotes/origin/main", commit: "a".repeat(40) },
		}),
		setLayout: async (input: SetLayoutInput, options?: unknown) => (calls.set.push(input), setLayout(input, options as never)),
	});
	return { client, calls };
}

const ok = (input: SetLayoutInput, extra: Partial<SetLayoutResult> = {}): SetLayoutResult => ({
	view: input.view,
	branch: input.branch,
	file: "models/procurement/views/quote-approval-app-usage.layout.json",
	etag: "b".repeat(64),
	etagBefore: input.ifMatch,
	commit: "c".repeat(40),
	unchanged: false,
	dropped: [],
	warnings: [],
	...extra,
});

function renderPage(client: AisepModelClient, queries: { staleTime?: number } = {}) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, ...queries } } });
	return render(
		<QueryClientProvider client={queryClient}>
			<AisepViewsPage client={client} />
		</QueryClientProvider>,
	);
}

async function pickRef(name: string) {
	await userEvent.click(screen.getByRole("combobox", { name: en["views.ref.label"] }));
	await userEvent.click(await screen.findByRole("option", { name }));
}

/** A button once it can be pressed (a view just opened may still be read again). */
async function enabled(name: string) {
	const button = await screen.findByRole("button", { name });
	await vi.waitFor(() => expect(button).toBeEnabled());
	return button;
}

/** Opens the view on the editable branch and enters edit mode. */
async function startEditing(client: AisepModelClient, queries?: { staleTime?: number }) {
	const page = renderPage(client, queries);
	await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
	await screen.findByRole("img", { name: "Layered Viewpoint" });
	await pickRef(`Branch ${BRANCH}`);
	await userEvent.click(await enabled(en["views.layout.edit"]));
	await screen.findAllByRole("button", { name: "Select 报价应用" }); // the labels of this ref are in
	return page;
}

const box = (iri: string) => screen.getByRole("button", { name: `Select ${iri === "quoteApp" ? "报价应用" : iri}` });

function drag(target: HTMLElement, dx: number, dy: number, init: { altKey?: boolean } = {}) {
	fireEvent.pointerDown(target, { clientX: 100, clientY: 100, pointerId: 1 });
	fireEvent.pointerMove(target, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 1, ...init });
	fireEvent.pointerUp(target, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 1 });
	fireEvent.click(target, { detail: 1 });
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("layout editing: which refs (design §7)", () => {
	it("is read-only on the server's checkout, on main and on an approval's commit, with no edit button", async () => {
		const { client } = stub(async (input) => ok(input));
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		expect(await screen.findByText(en["views.layout.readOnly.worktree"])).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: en["views.layout.edit"] })).toBeNull();
		await pickRef("Main branch (refs/remotes/origin/main)");
		expect(await screen.findByText(en["views.layout.readOnly.main"])).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: en["views.layout.edit"] })).toBeNull();
		// 「选择分支」 opens the ref picker's list.
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.chooseBranch"] }));
		await userEvent.click(await screen.findByRole("option", { name: "Approval: 架构基线 (1cac09c)" }));
		expect(await screen.findByText(en["views.layout.readOnly.snapshot"])).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: en["views.layout.edit"] })).toBeNull();
		expect(screen.queryByRole("button", { name: en["views.layout.chooseBranch"] })).toBeNull();
	});

	it("offers nothing on a view without the P3 layout field (a projection, or a server before P3)", async () => {
		const { client } = stub(async (input) => ok(input), [{ ...rendered(), layout: undefined }, { ...rendered(), layout: undefined }]);
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		await screen.findByRole("img", { name: "Layered Viewpoint" });
		await pickRef(`Branch ${BRANCH}`);
		await screen.findByRole("img", { name: "Layered Viewpoint" });
		expect(screen.queryByRole("button", { name: en["views.layout.edit"] })).toBeNull();
		expect(screen.queryByText(en["views.layout.readOnly.worktree"])).toBeNull();
	});
});

describe("layout editing: moving boxes", () => {
	it("drags an element past 3 px (snapped to 8), leaves the boundary alone, and keeps the SVG an <img>", async () => {
		const { client, calls } = stub(async (input) => ok(input));
		const { container } = await startEditing(client);
		const app = box("quoteApp");
		drag(app, 40, 0);
		// Base (40−20, 40−30) = (20, 10); +40 → (60, 10) → grid (64, 8); shown at diagram + origin.
		expect(app.style.left).toBe("84px");
		expect(app.style.top).toBe("38px");
		expect(app).toHaveAttribute("data-moved", "true");
		expect(app).toHaveTextContent("报价应用");
		expect(screen.getAllByTestId("aisep-layout-origin")).toHaveLength(1);
		// The drag is not a pick.
		expect(screen.queryByRole("complementary", { name: en["views.element.label"] })).toBeNull();
		// The boundary does not drag: a press there pans.
		const boundary = box("procurementSystem");
		drag(boundary, 50, 50);
		expect(boundary.style.left).toBe("10px");
		expect(screen.getByRole("heading", { level: 2, name: /^• / })).toBeInTheDocument();
		expect(container.querySelector("svg [data-kind]")).toBeNull();
		expect(calls.set).toEqual([]);
	});

	it("treats a press that moves 3 px or less as a pick; Alt turns snapping off", async () => {
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		const app = box("quoteApp");
		drag(app, 2, 1);
		expect(app).not.toHaveAttribute("data-moved");
		expect(app).toHaveAttribute("aria-pressed", "true");
		drag(box("buyer"), 13, 5, { altKey: true });
		// Base (220, 10) + (13, 5), no grid.
		expect(box("buyer").style.left).toBe(`${233 + 20}px`);
		expect(box("buyer").style.top).toBe(`${15 + 30}px`);
	});

	it("moves with the arrow keys (8, Shift 40) and the side panel's X/Y fields, and announces it", async () => {
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		const app = box("quoteApp");
		app.focus();
		await userEvent.keyboard("{ArrowRight}");
		expect(app.style.left).toBe(`${28 + 20}px`);
		await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
		expect(app.style.top).toBe(`${50 + 30}px`);
		expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Moved 报价应用 to 28, 50");
		await userEvent.click(app);
		const panel = screen.getByRole("complementary", { name: en["views.element.label"] });
		const x = within(panel).getByRole("spinbutton", { name: en["views.layout.x"] });
		expect(x).toHaveValue(28);
		fireEvent.change(x, { target: { value: "300" } });
		expect(app.style.left).toBe("320px");
		fireEvent.change(within(panel).getByRole("spinbutton", { name: en["views.layout.y"] }), { target: { value: "0" } });
		expect(app.style.top).toBe("30px");
	});

	it("lets an X/Y field be emptied before typing, moving nothing until it holds a number", async () => {
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		const app = box("quoteApp");
		await userEvent.click(app);
		const x = screen.getByRole("spinbutton", { name: en["views.layout.x"] });
		await userEvent.clear(x);
		expect(x).toHaveValue(null);
		expect(app.style.left).toBe("40px");
		await userEvent.type(x, "300");
		expect(app.style.left).toBe("320px");
		// Left empty, it shows the box's place again.
		await userEvent.clear(x);
		await userEvent.tab();
		expect(x).toHaveValue(300);
	});

	it("shows the other box's place after picking it with a field left half-typed", async () => {
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		await userEvent.click(box("quoteApp"));
		await userEvent.clear(screen.getByRole("spinbutton", { name: en["views.layout.x"] }));
		await userEvent.click(box("buyer"));
		expect(screen.getByRole("spinbutton", { name: en["views.layout.x"] })).toHaveValue(220);
	});

	it("reads the labels on the picked ref, and shows that ref's", async () => {
		const { client } = stub(async (input) => ok(input));
		const refs: unknown[] = [];
		client.query = async (sparql: string, options?: { ref?: string }) => {
			if (sparql !== ELEMENTS_QUERY) return rows(sparql);
			refs.push(options?.ref);
			return { kind: "select", variables: [], truncated: false, rows: [row("quoteApp", options?.ref === BRANCH ? "分支上的名字" : "检出里的名字")] };
		};
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		expect(await screen.findByRole("button", { name: "Select 检出里的名字" })).toBeInTheDocument();
		await pickRef(`Branch ${BRANCH}`);
		expect(await screen.findByRole("button", { name: "Select 分支上的名字" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Select 检出里的名字" })).toBeNull();
		expect(refs).toEqual([undefined, BRANCH]);
	});

	it("tells two elements with the same label apart by their local names", async () => {
		const { client } = stub(async (input) => ok(input));
		client.query = async (sparql: string) =>
			sparql === ELEMENTS_QUERY
				? { kind: "select", variables: [], truncated: false, rows: [row("quoteApp", "报价"), row("buyer", "报价"), row("procurementSystem", "采购系统")] }
				: rows(sparql);
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		expect(await screen.findByRole("button", { name: "Select 报价 (quoteApp)" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Select 报价 (buyer)" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Select 采购系统" })).toBeInTheDocument();
	});

	it("Esc cancels a drag in progress", async () => {
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		const app = box("quoteApp");
		fireEvent.pointerDown(app, { clientX: 100, clientY: 100, pointerId: 1 });
		fireEvent.pointerMove(app, { clientX: 180, clientY: 100, pointerId: 1 });
		expect(app.style.left).not.toBe("40px");
		fireEvent.keyDown(window, { key: "Escape" });
		expect(app.style.left).toBe("40px");
		fireEvent.pointerMove(app, { clientX: 260, clientY: 100, pointerId: 1 });
		expect(app.style.left).toBe("40px");
	});

	it("asks before a draft is lost to another ref, and stays when the user says no", async () => {
		const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await pickRef("Main branch (refs/remotes/origin/main)");
		expect(confirm).toHaveBeenCalledWith(en["views.layout.leaveConfirm"]);
		expect(box("quoteApp")).toHaveAttribute("data-moved", "true");
		confirm.mockReturnValue(true);
		await pickRef("Main branch (refs/remotes/origin/main)");
		expect(await screen.findByText(en["views.layout.readOnly.main"])).toBeInTheDocument();
	});

	it("asks before a draft is lost to another view, and stays when the user says no", async () => {
		const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
		const { client } = stub(async (input) => ok(input));
		const other = { ...LIST.models[0].views[0], iri: `${M}view-other`, label: "另一个视图", render: { view: `${M}view-other` } };
		client.listViews = async () => ({ ...LIST, models: [{ ...LIST.models[0], views: [...LIST.models[0].views, other] }] });
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		expect(confirm).toHaveBeenCalledWith(en["views.layout.leaveConfirm"]);
		expect(box("quoteApp")).toHaveAttribute("data-moved", "true");
		confirm.mockReturnValue(true);
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		await vi.waitFor(() => expect(screen.queryByRole("button", { name: en["views.layout.save"] })).toBeNull());
		expect(screen.queryByRole("heading", { level: 2, name: /^• / })).toBeNull();
	});

	it("keeps 保存布局 disabled until a box has moved", async () => {
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		expect(screen.getByRole("button", { name: en["views.layout.save"] })).toBeDisabled();
		drag(box("quoteApp"), 40, 0);
		expect(screen.getByRole("button", { name: en["views.layout.save"] })).toBeEnabled();
	});

	it("moves only the first element hit of an IRI", async () => {
		const twice = [...HITS, { iri: `${M}quoteApp`, kind: "element", x: 40, y: 200, width: 120, height: 60 }];
		const { client } = stub(async (input) => ok(input), Array.from({ length: 4 }, () => ({ ...rendered(), hits: twice })));
		await startEditing(client);
		const [first, repeat] = screen.getAllByRole("button", { name: "Select 报价应用" });
		drag(first, 40, 0);
		expect(first).toHaveAttribute("data-moved", "true");
		expect(repeat.style.left).toBe("40px");
		expect(repeat.style.top).toBe("200px");
	});

	it("discards the draft client-side, without a call", async () => {
		const { client, calls } = stub(async (input) => ok(input));
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.discard"] }));
		expect(box("quoteApp").style.left).toBe("40px");
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeInTheDocument();
		expect(calls.set).toEqual([]);
	});
});

describe("layout editing: saving (view_set_layout, design §3.1)", () => {
	it("saves every element box as integers, with the drawing's etag as ifMatch, then redraws on the branch", async () => {
		const { client, calls } = stub(
			async (input) => ok(input, { warnings: ["连线穿过〈C〉"] }),
			[rendered(), rendered(), { ...rendered(), warnings: ["连线穿过〈C〉", "另一条"] }],
		);
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		const before = calls.render.length;
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(calls.set).toEqual([
			{
				view: VIEW,
				branch: BRANCH,
				ifMatch: ETAG,
				layout: {
					format: "aisep-layout/1",
					view: VIEW,
					nodes: {
						[`${M}quoteApp`]: { x: 64, y: 8, w: 120, h: 60 },
						[`${M}buyer`]: { x: 220, y: 10, w: 120, h: 60 },
					},
				},
			},
		]);
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expect(screen.getByText(en["views.layout.savedWarnings"])).toBeInTheDocument();
		await vi.waitFor(() => expect(calls.render.length).toBe(before + 1));
		// Listed once, with the drawing's own warnings, folded until asked for.
		const summary = await screen.findByText("Warnings: 2");
		expect(screen.getAllByText("连线穿过〈C〉")).toHaveLength(1);
		expect(screen.getByText("连线穿过〈C〉")).not.toBeVisible();
		await userEvent.click(summary);
		expect(screen.getByText("连线穿过〈C〉")).toBeVisible();
		expect(calls.render.at(-1)).toEqual({ view: VIEW, ref: BRANCH });
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeInTheDocument();
	});

	it("restores the automatic layout after a confirmation, by sending layout: null", async () => {
		const { client, calls } = stub(async (input) => ok(input, { etag: "absent", commit: "d".repeat(40) }));
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		await screen.findByRole("img", { name: "Layered Viewpoint" });
		await pickRef(`Branch ${BRANCH}`);
		await userEvent.click(await enabled(en["views.layout.restoreAuto"]));
		expect(calls.set).toEqual([]);
		const dialog = screen.getByRole("alertdialog", { name: en["views.layout.restoreAuto"] });
		await userEvent.click(within(dialog).getByRole("button", { name: en["views.layout.restoreYes"] }));
		expect(calls.set).toEqual([{ view: VIEW, branch: BRANCH, layout: null, ifMatch: ETAG }]);
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
	});

	const OTHER = { ...LIST.models[0].views[0], iri: `${M}view-other`, label: "另一个视图", render: { view: `${M}view-other` } };
	const twoViews = async () => ({ ...LIST, models: [{ ...LIST.models[0], views: [...LIST.models[0].views, OTHER] }] });

	/** Draws the other view and comes back: both are cached, so switching has no loading state in between. */
	const visitBoth = async () => {
		for (const name of [/另一个视图/, /报价审批应用使用视图/]) {
			await userEvent.click(screen.getByRole("button", { name }));
			await enabled(en["views.layout.edit"]);
		}
	};

	it("does not carry the restore confirmation over to another view", async () => {
		const { client, calls } = stub(async (input) => ok(input));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		await userEvent.click(await enabled(en["views.layout.restoreAuto"]));
		expect(screen.getByRole("alertdialog", { name: en["views.layout.restoreAuto"] })).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		expect(await screen.findByRole("button", { name: en["views.layout.restoreAuto"] })).toBeInTheDocument();
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(calls.set).toEqual([]);
	});

	it("a save that returns after moving to another view neither shows there nor drops that view's draft", async () => {
		vi.spyOn(window, "confirm").mockReturnValue(true);
		let finish: (() => void) | undefined;
		const { client, calls } = stub((input) => new Promise((resolve) => (finish = () => resolve(ok(input)))));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		await userEvent.click(await enabled(en["views.layout.edit"]));
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		await userEvent.click(await enabled(en["views.layout.edit"]));
		drag(box("quoteApp"), 0, 40);
		const renders = calls.render.length;
		finish?.();
		await vi.waitFor(() => expect(calls.render.length).toBeGreaterThan(renders)); // the first view is redrawn
		expect(screen.queryByText(en["views.layout.saved"])).toBeNull();
		expect(box("quoteApp")).toHaveAttribute("data-moved", "true");
		expect(screen.getByRole("button", { name: en["views.layout.save"] })).toBeEnabled();
	});

	/** A saves (dirty), the user goes to B; the answer comes when finish is called. */
	const saveAndLeave = async (answer: (input: SetLayoutInput) => Promise<SetLayoutResult>) => {
		vi.spyOn(window, "confirm").mockReturnValue(true);
		let finish = () => {};
		const { client, calls } = stub((input) => new Promise((resolve) => (finish = () => resolve(answer(input)))));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		await userEvent.click(await enabled(en["views.layout.edit"]));
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		await screen.findByRole("button", { name: en["views.layout.edit"] });
		return { calls, finish: () => finish() };
	};
	const back = () => userEvent.click(screen.getByRole("button", { name: /报价审批应用使用视图/ }));

	it("A→B→A while A is being saved: A cannot be edited, saved or restored until its answer is in", async () => {
		const { calls, finish } = await saveAndLeave(async (input) => ok(input));
		expect(window.confirm).toHaveBeenLastCalledWith(en["views.layout.leaveSaving"]);
		await enabled(en["views.layout.edit"]); // B itself is free
		await back();
		expect(screen.getByText(en["views.layout.saving"])).toBeInTheDocument();
		const edit = screen.getByRole("button", { name: en["views.layout.edit"] });
		expect(edit).toBeDisabled();
		expect(screen.getByRole("button", { name: en["views.layout.restoreAuto"] })).toBeDisabled();
		await userEvent.click(edit);
		expect(screen.queryByRole("button", { name: en["views.layout.save"] })).toBeNull();
		finish();
		// Its answer is shown on A, and the new draft started after it stays.
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		await vi.waitFor(() => expect(edit).toBeEnabled());
		await userEvent.click(edit);
		drag(box("quoteApp"), 0, 40);
		expect(box("quoteApp")).toHaveAttribute("data-moved", "true");
		expect(calls.set).toHaveLength(1);
	});

	it("A→B→A while A is being restored: no second write can be sent", async () => {
		let finish = () => {};
		const { client, calls } = stub((input) => new Promise((resolve) => (finish = () => resolve(ok(input)))));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		await userEvent.click(await enabled(en["views.layout.restoreAuto"]));
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.restoreYes"] }));
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		await back();
		expect(screen.getByRole("button", { name: en["views.layout.restoreAuto"] })).toBeDisabled();
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeDisabled();
		finish();
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expect(calls.set).toHaveLength(1);
	});

	it("nothing moves while the draft is being saved, so the answer is about what was sent", async () => {
		let finish = () => {};
		const { client } = stub(() => new Promise((_, reject) => (finish = () => reject(new AisepToolError("DIRTY_WORKTREE", "refused", false, undefined, { reason: "dirty-worktree" })))));
		await startEditing(client);
		await userEvent.click(box("quoteApp"));
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Moved 报价应用 to 64, 8");
		// Nor is a move announced that does not happen.
		drag(box("quoteApp"), 0, 80);
		expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Moved 报价应用 to 64, 8");
		box("quoteApp").focus();
		await userEvent.keyboard("{ArrowDown}");
		expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Moved 报价应用 to 64, 8");
		expect(box("quoteApp").style.left).toBe("84px");
		expect(box("quoteApp").style.top).toBe("38px");
		expect(screen.getByRole("spinbutton", { name: en["views.layout.x"] })).toBeDisabled();
		finish();
		expect(await screen.findByRole("alert")).toHaveTextContent(en["views.layout.rejected.dirty"]);
		drag(box("quoteApp"), 0, 80);
		expect(box("quoteApp").style.top).not.toBe("38px");
	});

	it("a save that fails after the user left says so on the page, and on its own view when the user comes back", async () => {
		const refused = new AisepToolError("DIRTY_WORKTREE", "refused", false, undefined, { reason: "dirty-worktree" });
		const { finish } = await saveAndLeave(() => Promise.reject(refused));
		drag(box("quoteApp"), 0, 0);
		finish();
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(
			`The layout change to “Layered Viewpoint” on branch ${BRANCH} was not saved. ${en["views.layout.rejected.dirty"]}`,
		);
		await back();
		expect(screen.getAllByRole("alert")).toHaveLength(1);
		expect(screen.getByRole("alert")).toHaveTextContent(en["views.layout.rejected.dirty"]);
		expect(screen.getByRole("alert")).not.toHaveTextContent("Layered Viewpoint");
		await enabled(en["views.layout.edit"]);
		// Seen there: it does not follow the user to the other view.
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	const noCopy: [string, Error, string, string][] = [
		["not from the server", new TypeError("Failed to fetch"), en["error.unexpected"], "Failed to fetch"],
		["of a reason without its own copy", new AisepToolError("COMMIT_FAILED", "hook said no", false, "run it by hand", { reason: "some-new-reason" }), en["error.code.COMMIT_FAILED"], "hook said no (run it by hand)"],
	];
	it.each(noCopy)("a save that fails after the user left for an error %s says what it means, with the original words", async (_, error, meaning, detail) => {
		const { finish } = await saveAndLeave(() => Promise.reject(error));
		finish();
		const said = `${en["views.layout.saveError"].replace("{{message}}", meaning)}Details: ${detail}`;
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(`The layout change to “Layered Viewpoint” on branch ${BRANCH} was not saved. ${said}`);
		await back();
		expect(screen.getByRole("alert").textContent).toBe(said);
		await enabled(en["views.layout.edit"]);
	});

	it("a conflict after the user left says so too, and can be closed", async () => {
		const conflict = new AisepToolError("CONFLICT", "if-match failed", true, undefined, { reason: "if-match-failed", currentEtag: "e".repeat(64) });
		const { finish } = await saveAndLeave(() => Promise.reject(conflict));
		finish();
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent(en["views.layout.conflict"]);
		// Read as one string (role=alert), the two sentences need a space between them.
		expect(alert).toHaveTextContent(`was not saved. ${en["views.layout.conflict"]}`);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		await userEvent.click(within(alert).getByRole("button", { name: en["views.element.close"] }));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("does not start editing on its own when the user left while 基于对方版本重新编辑 was reading", async () => {
		const conflict = new AisepToolError("CONFLICT", "if-match failed", true, undefined, { reason: "if-match-failed", currentEtag: "e".repeat(64) });
		const { client } = stub(async () => Promise.reject(conflict));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		await userEvent.click(await enabled(en["views.layout.edit"]));
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		const dialog = await screen.findByRole("alertdialog");
		const read = client.renderView;
		client.renderView = () => new Promise(() => undefined);
		await userEvent.click(within(dialog).getByRole("button", { name: en["views.layout.reeditTheirs"] }));
		client.renderView = read;
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		await enabled(en["views.layout.edit"]);
		await back();
		expect(await enabled(en["views.layout.edit"])).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: en["views.layout.save"] })).toBeNull();
	});

	it("reads the saved view again on the way back when leaving cut the redraw short", async () => {
		const { client } = stub(async (input) => ok(input));
		client.listViews = twoViews;
		await startEditing(client, { staleTime: 60_000 }); // the app keeps a drawing fresh for a while, too
		await visitBoth();
		await userEvent.click(await enabled(en["views.layout.edit"]));
		drag(box("quoteApp"), 40, 0);
		let redraws = 0;
		const read = client.renderView;
		client.renderView = () => (redraws++, new Promise(() => undefined));
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		expect(redraws).toBe(1);
		let redraw = () => {};
		client.renderView = () => (redraws++, new Promise((resolve) => (redraw = () => resolve(rendered("e".repeat(64))))));
		await back();
		expect(redraws).toBe(2);
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeDisabled();
		redraw();
		await enabled(en["views.layout.edit"]);
		client.renderView = read;
	});

	it("does not start a draft from a drawing that is being read again", async () => {
		const { client } = stub(async (input) => ok(input));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		let redraw = () => {};
		client.renderView = () => new Promise((resolve) => (redraw = () => resolve(rendered("e".repeat(64)))));
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ })); // cached, read again in the background
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeDisabled();
		expect(screen.getByRole("button", { name: en["views.layout.restoreAuto"] })).toBeDisabled();
		redraw();
		await enabled(en["views.layout.edit"]);
	});

	it("does not carry a view's announcement over to another view", async () => {
		vi.spyOn(window, "confirm").mockReturnValue(true);
		const { client } = stub(async (input) => ok(input));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		await userEvent.click(await enabled(en["views.layout.edit"]));
		drag(box("quoteApp"), 40, 0);
		expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Moved 报价应用 to 64, 8");
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		expect(await screen.findByRole("status", { name: "" })).toBeEmptyDOMElement();
	});

	it("does not announce a late save on another view", async () => {
		const { calls, finish } = await saveAndLeave(async (input) => ok(input));
		const renders = calls.render.length;
		finish();
		await vi.waitFor(() => expect(calls.render.length).toBeGreaterThan(renders));
		expect(screen.getByRole("status", { name: "" })).toBeEmptyDOMElement();
	});

	it("says why a layout file that is not a regular one can be neither edited nor restored", async () => {
		const unsafe = { ...rendered("unsafe"), layout: { ...rendered().layout!, etag: "unsafe", source: "invalid" as const } };
		const { client, calls } = stub(async (input) => ok(input), [unsafe, unsafe]);
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		await screen.findByRole("img", { name: "Layered Viewpoint" });
		await pickRef(`Branch ${BRANCH}`);
		expect(await screen.findByText(en["views.layout.unsafe"])).toBeInTheDocument();
		expect(screen.getByRole("button", { name: en["views.layout.restoreAuto"] })).toBeDisabled();
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeDisabled();
		expect(calls.set).toEqual([]);
	});

	it("on CONFLICT offers only 载入对方版本 and 基于对方版本重新编辑", async () => {
		const theirs = "e".repeat(64);
		const conflict = new AisepToolError("CONFLICT", "if-match failed", true, undefined, { reason: "if-match-failed", currentEtag: theirs });
		const { client, calls } = stub(async () => Promise.reject(conflict), [rendered(), rendered(), rendered(theirs), rendered(theirs)]);
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		const dialog = await screen.findByRole("alertdialog", { name: en["views.layout.conflictTitle"] });
		expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual([
			en["views.layout.loadTheirs"],
			en["views.layout.reeditTheirs"],
		]);
		await userEvent.click(within(dialog).getByRole("button", { name: en["views.layout.reeditTheirs"] }));
		// Back in edit mode on their drawing; the old draft is not reapplied, the next save is conditional on their etag.
		expect(await screen.findByRole("button", { name: en["views.layout.save"] })).toBeInTheDocument();
		expect(box("quoteApp").style.left).toBe("40px");
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(calls.set.at(-1)?.ifMatch).toBe(theirs);
		await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en["views.layout.loadTheirs"] }));
		expect(await screen.findByRole("button", { name: en["views.layout.edit"] })).toBeInTheDocument();
	});

	it("says that it is drawing, not saving, while 载入对方版本 reads", async () => {
		const conflict = new AisepToolError("CONFLICT", "if-match failed", true, undefined, { reason: "if-match-failed", currentEtag: "e".repeat(64) });
		const { client } = stub(async () => Promise.reject(conflict));
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		const dialog = await screen.findByRole("alertdialog");
		let redraw = () => {};
		client.renderView = () => new Promise((resolve) => (redraw = () => resolve(rendered("e".repeat(64)))));
		await userEvent.click(within(dialog).getByRole("button", { name: en["views.layout.loadTheirs"] }));
		expect(screen.getByText(en["views.rendering"])).toBeInTheDocument();
		expect(screen.queryByText(en["views.layout.saving"])).toBeNull();
		redraw();
		await enabled(en["views.layout.edit"]);
		expect(screen.queryByText(en["views.rendering"])).toBeNull();
	});

	it("says that it is drawing, not saving, once a save is in and its redraw is not", async () => {
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		let redraw = () => {};
		client.renderView = () => new Promise((resolve) => (redraw = () => resolve(rendered())));
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expect(screen.getByText(en["views.rendering"])).toBeInTheDocument();
		expect(screen.queryByText(en["views.layout.saving"])).toBeNull();
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeDisabled();
		redraw();
		await enabled(en["views.layout.edit"]);
		expect(screen.queryByText(en["views.rendering"])).toBeNull();
	});

	it("takes a CONFLICT whose currentEtag is our own content as saved (a retried save), with no dialog", async () => {
		let sent: SetLayoutInput | undefined;
		const { client } = stub(async (input) => {
			sent = input;
			const currentEtag = await layoutEtag(input.layout as NonNullable<SetLayoutInput["layout"]>);
			throw new AisepToolError("CONFLICT", "if-match failed", true, undefined, { reason: "if-match-failed", currentEtag });
		});
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expect(sent).toBeDefined();
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	it("takes a CONFLICT on a retried restore, with no file left on the branch, as restored", async () => {
		const { client } = stub(async () =>
			Promise.reject(new AisepToolError("CONFLICT", "if-match failed", true, undefined, { reason: "if-match-failed", currentEtag: "absent" })),
		);
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		await screen.findByRole("img", { name: "Layered Viewpoint" });
		await pickRef(`Branch ${BRANCH}`);
		await userEvent.click(await enabled(en["views.layout.restoreAuto"]));
		const dialog = screen.getByRole("alertdialog", { name: en["views.layout.restoreAuto"] });
		await userEvent.click(within(dialog).getByRole("button", { name: en["views.layout.restoreYes"] }));
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	const refusals: [string, Record<string, unknown>, string][] = [
		["dirty-worktree", { paths: ["x.ttl"] }, en["views.layout.rejected.dirty"]],
		["index-flags", {}, en["views.layout.rejected.dirty"]],
		["disk-differs-from-tip", {}, en["views.layout.rejected.dirty"]],
		["protected-branch", {}, en["views.layout.readOnly.main"]],
		["approved-after-merge-base", { paths: [], commits: [] }, en["views.layout.rejected.approved"]],
		["layout-occludes-member", { iris: [`${M}buyer`, `${M}quoteApp`] }, "buyer is mostly covered by 报价应用; move it away, then save."],
		[
			"layout-hides-relationship",
			{ iris: [`${M}quoteApp`, `${M}buyer`] },
			"The link from 报价应用 to buyer can no longer be seen; move the two boxes apart a little.",
		],
		["layout-too-sparse", { iris: [`${M}buyer`] }, "buyer is too far from the other boxes to read when zoomed out; move it closer."],
	];
	it.each(refusals)("explains a %s refusal and keeps the draft", async (reason, details, message) => {
		const code = reason === "protected-branch" ? "INVALID_ARGUMENT" : reason.startsWith("layout-") || reason === "approved-after-merge-base" ? "WRITE_REJECTED" : "DIRTY_WORKTREE";
		const { client } = stub(async () => Promise.reject(new AisepToolError(code, "refused", false, undefined, { reason, ...details })));
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(await screen.findByRole("alert")).toHaveTextContent(message);
		expect(box("quoteApp")).toHaveAttribute("data-moved", "true");
		expect(screen.getByRole("button", { name: en["views.layout.save"] })).toBeInTheDocument();
	});
});

describe("layout editing: what the page registers for leaving (AisepLayoutLeaveGuard)", () => {
	const spyRisk = () => vi.spyOn(aoBridge.app, "setChatDraftRisk").mockImplementation(() => undefined);
	type Risk = ReturnType<typeof spyRisk>;

	/** Whether the page asks before it unloads. */
	const asksOnUnload = () => {
		const event = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(event);
		return event.defaultPrevented;
	};
	const expectRisk = (risk: Risk, detail: string) => {
		expect(risk.mock.lastCall?.[0]).not.toEqual([]);
		expect(risk.mock.lastCall?.[1]?.detail).toBe(detail);
		expect(asksOnUnload()).toBe(true);
	};
	const expectCleared = (risk: Risk) => {
		expect(risk).toHaveBeenLastCalledWith([]);
		expect(asksOnUnload()).toBe(false);
	};

	it("registers nothing until a box has moved, then the risk, and clears it when the draft is discarded", async () => {
		const risk = spyRisk();
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		expect(risk).not.toHaveBeenCalled();
		expect(asksOnUnload()).toBe(false);
		drag(box("quoteApp"), 40, 0);
		expectRisk(risk, en["views.layout.leaveConfirm"]);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.discard"] }));
		expectCleared(risk);
	});

	it("says that the draft is still being saved, and clears the risk once it is", async () => {
		const risk = spyRisk();
		let finish = () => {};
		const { client } = stub((input) => new Promise((resolve) => (finish = () => resolve(ok(input)))));
		await startEditing(client);
		box("quoteApp").focus();
		await userEvent.keyboard("{ArrowRight}");
		expectRisk(risk, en["views.layout.leaveConfirm"]);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expectRisk(risk, en["views.layout.leaveSaving"]);
		finish();
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expectCleared(risk);
	});

	it("clears the risk as soon as the save is in, while its redraw is not", async () => {
		const risk = spyRisk();
		const { client } = stub(async (input) => ok(input));
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		client.renderView = () => new Promise(() => undefined);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expectCleared(risk);
		expect(screen.getByText(en["views.rendering"])).toBeInTheDocument();
	});

	it("registers a restore without a draft until it is answered", async () => {
		const risk = spyRisk();
		let finish = () => {};
		const { client } = stub((input) => new Promise((resolve) => (finish = () => resolve(ok(input)))));
		await startEditing(client);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.restoreAuto"] }));
		expect(risk).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.restoreYes"] }));
		expectRisk(risk, en["views.layout.leaveSaving"]);
		finish();
		expect(await screen.findByText(en["views.layout.saved"])).toBeInTheDocument();
		expectCleared(risk);
	});

	it("speaks of this view's draft, not of another view's save, when both could be lost", async () => {
		vi.spyOn(window, "confirm").mockReturnValue(true);
		const risk = spyRisk();
		let finish = () => {};
		const { client } = stub((input) => new Promise((resolve) => (finish = () => resolve(ok(input)))));
		const other = { ...LIST.models[0].views[0], iri: `${M}view-other`, label: "另一个视图", render: { view: `${M}view-other` } };
		client.listViews = async () => ({ ...LIST, models: [{ ...LIST.models[0], views: [...LIST.models[0].views, other] }] });
		await startEditing(client);
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		expectRisk(risk, en["views.layout.leaveSaving"]);
		await userEvent.click(await enabled(en["views.layout.edit"]));
		drag(box("quoteApp"), 40, 0);
		expectRisk(risk, en["views.layout.leaveConfirm"]);
		finish();
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.discard"] }));
		await vi.waitFor(() => expectCleared(risk));
	});
});

describe("the fixture client", () => {
	it("is read-only for layouts", async () => {
		await expect(
			fixtureClient.setLayout({ view: VIEW, branch: BRANCH, layout: null, ifMatch: "absent" }),
		).rejects.toMatchObject({ code: "READ_ONLY_FIXTURE" });
	});
});
