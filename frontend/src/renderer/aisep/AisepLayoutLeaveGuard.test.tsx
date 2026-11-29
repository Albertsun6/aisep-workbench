import { createHashHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseChatDraftBoundaryKinds, parseChatDraftDialogCopy } from "../../shared/chat-draft-risk";
import { aoBridge } from "../lib/bridge";
import { AisepLayoutLeaveGuard } from "./AisepLayoutLeaveGuard";
import { aisepCatalogs, useAisepT } from "./i18n";

// The real router over a real hash history, and the main process's own parsers: what is borrowed from upstream
// (UPSTREAM.md) turns red here when upstream changes it.
const en = aisepCatalogs.en;
type SetRisk = NonNullable<typeof aoBridge.app.setChatDraftRisk>;

let setDirty: (dirty: boolean) => void;
let setSaving: (saving: boolean) => void;

function Views() {
	const [dirty, set] = useState(true);
	const [saving, setS] = useState(false);
	setDirty = set;
	setSaving = setS;
	const t = useAisepT();
	return (
		<>
			<h1>views</h1>
			{dirty ? <AisepLayoutLeaveGuard saving={saving} t={t} /> : null}
		</>
	);
}

async function openViews() {
	window.location.hash = "#/aisep/views";
	const root = createRootRoute({ component: Outlet });
	const router = createRouter({
		history: createHashHistory(),
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/aisep/$", component: Views }),
			createRoute({ getParentRoute: () => root, path: "/other", component: () => <h1>other</h1> }),
		]),
	});
	render(<RouterProvider router={router as never} />);
	await screen.findByRole("heading", { name: "views" });
	return router;
}

/** A blocked navigation's promise never settles, so it is not awaited. */
async function go(navigate: () => unknown) {
	await act(async () => {
		void navigate();
		await new Promise((resolve) => setTimeout(resolve, 20));
	});
}

/** Whether the page asks before it unloads. */
function asksOnUnload(): boolean {
	const event = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
}

const order: string[] = [];
let setRisk: ReturnType<typeof vi.fn<SetRisk>>;

beforeEach(() => {
	order.length = 0;
	setRisk = vi.fn<SetRisk>((kinds) => void order.push(kinds.length > 0 ? "risk" : "no risk"));
	vi.spyOn(aoBridge.app, "setChatDraftRisk").mockImplementation(setRisk);
	const add = window.addEventListener.bind(window);
	const remove = window.removeEventListener.bind(window);
	vi.spyOn(window, "addEventListener").mockImplementation((...args: Parameters<typeof add>) => {
		if (args[0] === "beforeunload") order.push("ask");
		add(...args);
	});
	vi.spyOn(window, "removeEventListener").mockImplementation((...args: Parameters<typeof remove>) => {
		if (args[0] === "beforeunload") order.push("no ask");
		remove(...args);
	});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("leaving an unsaved layout draft (design §7)", () => {
	it("registers a risk and copy the main process accepts as they are", async () => {
		await openViews();
		const [kinds, copy] = setRisk.mock.lastCall!;
		expect(kinds.length).toBeGreaterThan(0);
		expect(parseChatDraftBoundaryKinds([...kinds])).toEqual(kinds);
		expect(parseChatDraftDialogCopy(copy)).toEqual(copy);
		expect(copy).toEqual({
			title: en["views.layout.leave.title"],
			message: en["views.layout.leave.message"],
			detail: en["views.layout.leaveConfirm"],
			stay: en["views.layout.leave.stay"],
			leave: en["views.layout.leave.leave"],
		});
	});

	it("sets the risk and beforeunload as a pair, and clears both when nothing is left to lose", async () => {
		await openViews();
		expect(asksOnUnload()).toBe(true);
		order.length = 0;
		act(() => setDirty(false));
		expect(order).toEqual(["no ask", "no risk"]);
		expect(asksOnUnload()).toBe(false);
		order.length = 0;
		act(() => setDirty(true));
		expect(order).toEqual(["risk", "ask"]);
		expect(asksOnUnload()).toBe(true);
	});

	it("asks on another page: staying keeps the page, leaving goes there and clears the risk", async () => {
		const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
		const router = await openViews();
		await go(() => router.navigate({ to: "/other" as never }));
		expect(confirm).toHaveBeenCalledExactlyOnceWith(en["views.layout.leaveConfirm"]);
		expect(screen.getByRole("heading", { name: "views" })).toBeInTheDocument();
		expect(window.location.hash).toBe("#/aisep/views");
		confirm.mockReturnValue(true);
		await go(() => router.navigate({ to: "/other" as never }));
		expect(await screen.findByRole("heading", { name: "other" })).toBeInTheDocument();
		expect(setRisk).toHaveBeenLastCalledWith([]);
		expect(asksOnUnload()).toBe(false);
	});

	it("lets the page's own path through, and asks on a sibling AISEP page", async () => {
		const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
		const router = await openViews();
		await go(() => router.navigate({ href: "/aisep/views?x=1" } as never));
		expect(confirm).not.toHaveBeenCalled();
		expect(router.state.location.searchStr).toBe("?x=1");
		await go(() => router.navigate({ href: "/aisep/calls" } as never));
		expect(confirm).toHaveBeenCalledOnce();
		expect(router.state.location.pathname).toBe("/aisep/views");
	});

	it("says that a save is still running when that is what would be left", async () => {
		const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
		const router = await openViews();
		act(() => setSaving(true));
		expect(setRisk.mock.lastCall![1]?.detail).toBe(en["views.layout.leaveSaving"]);
		await go(() => router.navigate({ to: "/other" as never }));
		expect(confirm).toHaveBeenCalledWith(en["views.layout.leaveSaving"]);
	});
});
