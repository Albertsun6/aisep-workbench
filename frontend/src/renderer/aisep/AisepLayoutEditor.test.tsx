import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AisepViewsPage } from "./AisepViewsPage";
import {
	AisepToolError,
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

function rows(sparql: string): QueryResult {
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

function renderPage(client: AisepModelClient) {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

/** Opens the view on the editable branch and enters edit mode. */
async function startEditing(client: AisepModelClient) {
	const page = renderPage(client);
	await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
	await screen.findByRole("img", { name: "Layered Viewpoint" });
	await pickRef(`Branch ${BRANCH}`);
	await userEvent.click(await screen.findByRole("button", { name: en["views.layout.edit"] }));
	return page;
}

const box = (iri: string) => screen.getByRole("button", { name: `Select ${M}${iri}` });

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
		// 「选择分支」 takes the user to the ref picker.
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.chooseBranch"] }));
		expect(screen.getByRole("combobox", { name: en["views.ref.label"] })).toHaveFocus();
		await pickRef("Approval: 架构基线 (1cac09c)");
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
		expect(app).toHaveTextContent("quoteApp");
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
		expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Moved quoteApp to 28, 50");
		await userEvent.click(app);
		const panel = screen.getByRole("complementary", { name: en["views.element.label"] });
		const x = within(panel).getByRole("spinbutton", { name: en["views.layout.x"] });
		expect(x).toHaveValue(28);
		fireEvent.change(x, { target: { value: "300" } });
		expect(app.style.left).toBe("320px");
		fireEvent.change(within(panel).getByRole("spinbutton", { name: en["views.layout.y"] }), { target: { value: "0" } });
		expect(app.style.top).toBe("30px");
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
		const [first, repeat] = screen.getAllByRole("button", { name: `Select ${M}quoteApp` });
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
		const { client, calls } = stub(async (input) => ok(input, { warnings: ["连线穿过〈C〉"] }));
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
		expect(screen.getByText("连线穿过〈C〉")).toBeInTheDocument();
		expect(screen.getByText(en["views.layout.savedWarnings"])).toBeInTheDocument();
		await vi.waitFor(() => expect(calls.render.length).toBe(before + 1));
		expect(calls.render.at(-1)).toEqual({ view: VIEW, ref: BRANCH });
		expect(screen.getByRole("button", { name: en["views.layout.edit"] })).toBeInTheDocument();
	});

	it("restores the automatic layout after a confirmation, by sending layout: null", async () => {
		const { client, calls } = stub(async (input) => ok(input, { etag: "absent", commit: "d".repeat(40) }));
		renderPage(client);
		await userEvent.click(await screen.findByRole("button", { name: /报价审批应用使用视图/ }));
		await screen.findByRole("img", { name: "Layered Viewpoint" });
		await pickRef(`Branch ${BRANCH}`);
		await userEvent.click(await screen.findByRole("button", { name: en["views.layout.restoreAuto"] }));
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
			await screen.findByRole("button", { name: en["views.layout.edit"] });
		}
	};

	it("does not carry the restore confirmation over to another view", async () => {
		const { client, calls } = stub(async (input) => ok(input));
		client.listViews = twoViews;
		await startEditing(client);
		await visitBoth();
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.restoreAuto"] }));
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
		await userEvent.click(await screen.findByRole("button", { name: en["views.layout.edit"] }));
		drag(box("quoteApp"), 40, 0);
		await userEvent.click(screen.getByRole("button", { name: en["views.layout.save"] }));
		await userEvent.click(screen.getByRole("button", { name: /另一个视图/ }));
		await userEvent.click(await screen.findByRole("button", { name: en["views.layout.edit"] }));
		drag(box("quoteApp"), 0, 40);
		const renders = calls.render.length;
		finish?.();
		await vi.waitFor(() => expect(calls.render.length).toBeGreaterThan(renders)); // the first view is redrawn
		expect(screen.queryByText(en["views.layout.saved"])).toBeNull();
		expect(box("quoteApp")).toHaveAttribute("data-moved", "true");
		expect(screen.getByRole("button", { name: en["views.layout.save"] })).toBeEnabled();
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
		await userEvent.click(await screen.findByRole("button", { name: en["views.layout.restoreAuto"] }));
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
		["layout-occludes-member", { iris: [`${M}buyer`, `${M}quoteApp`] }, "buyer is mostly covered by quoteApp; move it away, then save."],
		[
			"layout-hides-relationship",
			{ iris: [`${M}quoteApp`, `${M}buyer`] },
			"The link from quoteApp to buyer can no longer be seen; move the two boxes apart a little.",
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

describe("the fixture client", () => {
	it("is read-only for layouts", async () => {
		await expect(
			fixtureClient.setLayout({ view: VIEW, branch: BRANCH, layout: null, ifMatch: "absent" }),
		).rejects.toMatchObject({ code: "READ_ONLY_FIXTURE" });
	});
});
