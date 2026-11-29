// Leaving the views page with an unsaved layout draft, or while a layout is being saved (ADR-032 P3; aisep coordination
// design-view-layout-p3 §7 「关窗口先确认」). Mounted only while there is something to lose, so a page without a draft has
// no guard at all. Three ways out:
// - another page (desktop and web): the router's blocker asks; switching view or ref stays on this path and asks itself;
// - the desktop window (close, quit, reload): the main process asks, if the renderer has registered a draft risk. AISEP
//   borrows the chat drafts' channel and one of its kinds unchanged (UPSTREAM.md); the copy shown is ours;
// - the browser tab (close, reload): beforeunload, with the browser's own copy.
// The risk and beforeunload are set and cleared together, in this order: in the desktop app a beforeunload without a
// registered risk silently keeps the window open (main.ts will-prevent-unload).
import { useBlocker } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import type { ChatDraftBoundaryKind } from "../../shared/chat-draft-risk";
import { aoBridge } from "../lib/bridge";
import type { AisepT } from "./i18n";

/** The main process only counts the kinds; it never branches on which one. An own kind would be dropped by its parser. */
const BORROWED_RISK: readonly ChatDraftBoundaryKind[] = ["persistence-failed"];

export function AisepLayoutLeaveGuard({ saving, t }: { saving: boolean; t: AisepT }) {
	const title = t("views.layout.leave.title");
	const message = t("views.layout.leave.message");
	const detail = t(saving ? "views.layout.leaveSaving" : "views.layout.leaveConfirm");
	const stay = t("views.layout.leave.stay");
	const leave = t("views.layout.leave.leave");
	useEffect(() => {
		const ask = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = ""; // older Chromium and Safari
		};
		aoBridge.app.setChatDraftRisk?.(BORROWED_RISK, { title, message, detail, stay, leave });
		window.addEventListener("beforeunload", ask);
		return () => {
			window.removeEventListener("beforeunload", ask);
			aoBridge.app.setChatDraftRisk?.([]);
		};
	}, [title, message, detail, stay, leave]);
	// enableBeforeUnload is off: after a back navigation the router ignores the next beforeunload, so ours is used.
	const shouldBlockFn = useCallback(
		({ current, next }: { current: { pathname: string }; next: { pathname: string } }) =>
			current.pathname !== next.pathname && !window.confirm(detail),
		[detail],
	);
	useBlocker({ shouldBlockFn, enableBeforeUnload: false });
	return null;
}
