// Layout editing on the views page (ADR-032 P3; aisep coordination design-view-layout-p3 §7). The draft is client-side
// only (ADR-013, ADR-032 第 7 款末句): nothing reaches the server until 「保存布局」, which writes one layout file with
// view_set_layout on a non-default branch. The SVG stays an <img>: links are redrawn by the server after the save.
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AisepErrorText } from "./AisepApprovalProgress";
import { AisepToolError, type AisepModelClient, type Iri, type LayoutBox, type LayoutPoint, type RenderedSvgView } from "./data/client";
import { layoutBoxes, layoutCoord, layoutEtag, layoutOf, type LayoutEditability } from "./data/layout";
import type { AisepT } from "./i18n";

/** One editing session: a view on a branch, the boxes as the server drew them, and what the user moved. */
export interface LayoutSession {
	/** The page's selected view and ref; the session belongs to that pair only. */
	key: string;
	view: Iri;
	branch: string;
	/** The ifMatch of the save: the etag the server gave with the drawing the draft started from. */
	etag: string;
	base: Record<Iri, LayoutBox>;
	moves: Record<Iri, LayoutPoint>;
}

export interface LayoutDraft {
	session: LayoutSession | undefined;
	/** Some box is not where the server drew it. */
	dirty: boolean;
	start: (session: Omit<LayoutSession, "moves">) => void;
	move: (iri: Iri, to: LayoutPoint) => void;
	/** Drops the draft; with a key, only when the draft is that session's (a save may return after the user moved on). */
	discard: (key?: string) => void;
	/** The aria-live text: moves, saves, conflicts. */
	announcement: string;
	announce: (text: string) => void;
}

export function localName(iri: string): string {
	return iri.replace(/^.*[#/](?=[^#/]+$)/, "");
}

/** Where a box is in the draft, in diagram coordinates. */
export function draftPosition(session: LayoutSession, iri: Iri): LayoutPoint | undefined {
	return session.moves[iri] ?? session.base[iri];
}

export function useLayoutDraft(): LayoutDraft {
	const [session, setSession] = useState<LayoutSession>();
	const [announcement, announce] = useState("");
	const start = useCallback((next: Omit<LayoutSession, "moves">) => setSession({ ...next, moves: {} }), []);
	const discard = useCallback(
		(key?: string) => setSession((current) => (current && key !== undefined && current.key !== key ? current : undefined)),
		[],
	);
	const move = useCallback((iri: Iri, to: LayoutPoint) => {
		setSession((current) => {
			if (!current || !(iri in current.base)) return current;
			const point = { x: layoutCoord(to.x), y: layoutCoord(to.y) };
			return { ...current, moves: { ...current.moves, [iri]: point } };
		});
	}, []);
	const dirty = useMemo(
		() =>
			session !== undefined &&
			Object.entries(session.moves).some(([iri, p]) => p.x !== session.base[iri].x || p.y !== session.base[iri].y),
		[session],
	);
	return { session, dirty, start, move, discard, announcement, announce };
}

/** The reasons of a refused save (design §3.1), each with copy that says what to do; the draft is kept. */
function rejectionMessage(error: AisepToolError, t: AisepT): ReactNode {
	const details = error.details ?? {};
	const reason = typeof details.reason === "string" ? details.reason : "";
	// The IRIs a geometry refusal names (view_set_layout's details.iris, in message order).
	const iris = Array.isArray(details.iris) ? details.iris.filter((i): i is string => typeof i === "string").map(localName) : [];
	switch (reason) {
		case "dirty-worktree":
		case "index-flags":
		case "disk-differs-from-tip":
			return t("views.layout.rejected.dirty");
		case "approved-after-merge-base":
			return t("views.layout.rejected.approved");
		case "protected-branch":
			return t("views.layout.readOnly.main");
		case "layout-occludes-member":
			if (iris.length >= 2) return t("views.layout.rejected.occludes", { a: iris[0], b: iris[1] });
			break;
		case "layout-hides-relationship":
			if (iris.length >= 2) return t("views.layout.rejected.hidesRelationship", { a: iris[0], b: iris[1] });
			break;
		case "layout-too-sparse":
			if (iris.length >= 1) return t("views.layout.rejected.tooSparse", { a: iris[0] });
			break;
	}
	return <AisepErrorText k="views.layout.saveError" error={error} />;
}

type Notice =
	| { kind: "saved"; warnings: string[] }
	| { kind: "rejected"; message: ReactNode }
	| { kind: "conflict" }
	| { kind: "confirmRestore" };

/**
 * The layout bar above the diagram: why the layout is read-only on this ref, or 编辑布局 / 保存 / 放弃 / 恢复自动布局,
 * and what the last save said. `reload` re-reads the drawing on the branch and returns it.
 */
export function LayoutEditBar({
	client,
	draft,
	sessionKey,
	viewIri,
	rendered,
	editability,
	reload,
	onChooseRef,
	t,
}: {
	client: AisepModelClient;
	draft: LayoutDraft;
	sessionKey: string;
	viewIri: Iri;
	rendered: RenderedSvgView;
	editability: LayoutEditability;
	reload: () => Promise<RenderedSvgView | undefined>;
	onChooseRef: () => void;
	t: AisepT;
}) {
	const [notice, setNotice] = useState<Notice>();
	const [busy, setBusy] = useState(false);
	const editing = draft.session?.key === sessionKey;
	const { announce } = draft;

	const begin = useCallback(
		(from: RenderedSvgView) => {
			if (editability.kind !== "editable" || !from.layout || !from.origin) return;
			draft.start({
				key: sessionKey,
				view: viewIri,
				branch: editability.branch,
				etag: from.layout.etag,
				base: layoutBoxes(from.hits ?? [], from.origin),
			});
		},
		[draft, editability, sessionKey, viewIri],
	);

	if (editability.kind === "none") return null;
	if (editability.kind !== "editable") {
		return (
			<div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-1 text-xs text-muted-foreground">
				<p role="note">{t(`views.layout.readOnly.${editability.kind}`)}</p>
				{editability.kind === "main" || editability.kind === "worktree" ? (
					<Button variant="ghost" size="sm" onClick={onChooseRef}>
						{t("views.layout.chooseBranch")}
					</Button>
				) : null}
			</div>
		);
	}
	const branch = editability.branch;

	const write = async (layout: ReturnType<typeof layoutOf> | null, ifMatch: string) => {
		setBusy(true);
		setNotice(undefined);
		try {
			const result = await client.setLayout({ view: viewIri, branch, layout, ifMatch });
			saved(result.warnings.map((w) => (typeof w === "string" ? w : w.message)));
		} catch (error) {
			if (error instanceof AisepToolError && error.code === "CONFLICT" && error.details?.reason === "if-match-failed") {
				// A retried save: the file on the branch is already what we sent (design §3.1), not someone else's; for a
				// restore that is no file at all.
				if (error.details.currentEtag === (layout ? await layoutEtag(layout) : "absent")) return saved([]);
				announce(t("views.layout.conflictAnnounce"));
				setNotice({ kind: "conflict" });
			} else if (error instanceof AisepToolError) {
				setNotice({ kind: "rejected", message: rejectionMessage(error, t) });
			} else {
				setNotice({ kind: "rejected", message: <AisepErrorText k="views.layout.saveError" error={error} /> });
			}
		} finally {
			setBusy(false);
		}
	};
	const saved = (warnings: string[]) => {
		draft.discard(sessionKey);
		announce(t("views.layout.savedAnnounce"));
		setNotice({ kind: "saved", warnings });
		void reload();
	};
	const save = () => {
		const session = draft.session;
		if (session?.key !== sessionKey) return;
		void write(layoutOf(session.view, session.base, session.moves), session.etag);
	};
	const loadTheirs = async (reedit: boolean) => {
		draft.discard();
		setNotice(undefined);
		const fresh = await reload();
		if (reedit && fresh) begin(fresh);
	};

	return (
		<div className="flex flex-col gap-1 border-b border-border px-4 py-1 text-xs">
			<div className="flex flex-wrap items-center gap-2">
				{editing ? (
					<>
						<Button size="sm" disabled={busy || !draft.dirty} onClick={save}>
							{t("views.layout.save")}
						</Button>
						<Button variant="ghost" size="sm" disabled={busy} onClick={() => (draft.discard(), setNotice(undefined))}>
							{t("views.layout.discard")}
						</Button>
						<span className="text-muted-foreground">{t("views.layout.editingHint")}</span>
					</>
				) : (
					<Button variant="outline" size="sm" disabled={busy} onClick={() => (setNotice(undefined), begin(rendered))}>
						{t("views.layout.edit")}
					</Button>
				)}
				{rendered.layout?.source !== "auto" ? (
					<Button variant="ghost" size="sm" disabled={busy} onClick={() => setNotice({ kind: "confirmRestore" })}>
						{t("views.layout.restoreAuto")}
					</Button>
				) : null}
				<span className="text-muted-foreground">{t("views.layout.branch", { branch })}</span>
			</div>
			<p role="status" aria-live="polite" className="sr-only">
				{draft.announcement}
			</p>
			{notice?.kind === "confirmRestore" ? (
				<div role="alertdialog" aria-label={t("views.layout.restoreAuto")} className="flex flex-wrap items-center gap-2">
					<span>{t("views.layout.restoreConfirm")}</span>
					<Button
						size="sm"
						variant="destructive"
						disabled={busy}
						onClick={() => void write(null, draft.session?.key === sessionKey ? draft.session.etag : (rendered.layout?.etag ?? "absent"))}
					>
						{t("views.layout.restoreYes")}
					</Button>
					<Button variant="ghost" size="sm" onClick={() => setNotice(undefined)}>
						{t("views.layout.cancel")}
					</Button>
				</div>
			) : null}
			{notice?.kind === "conflict" ? (
				<div role="alertdialog" aria-label={t("views.layout.conflictTitle")} className="flex flex-col gap-1 text-warning">
					<p>{t("views.layout.conflict")}</p>
					<div className="flex flex-wrap gap-2">
						<Button size="sm" variant="outline" onClick={() => void loadTheirs(false)}>
							{t("views.layout.loadTheirs")}
						</Button>
						<Button size="sm" variant="outline" onClick={() => void loadTheirs(true)}>
							{t("views.layout.reeditTheirs")}
						</Button>
					</div>
				</div>
			) : null}
			{notice?.kind === "rejected" ? (
				<p role="alert" className="break-words text-destructive">
					{notice.message}
				</p>
			) : null}
			{notice?.kind === "saved" ? (
				<div role="note" className="flex flex-col gap-1">
					<p className="text-foreground">{t("views.layout.saved")}</p>
					{notice.warnings.length > 0 ? (
						<div className="text-warning">
							<p>{t("views.layout.savedWarnings")}</p>
							<ul className="list-disc pl-4">
								{notice.warnings.map((w) => (
									<li key={w} className="break-words">
										{w}
									</li>
								))}
							</ul>
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}

/** The side panel's X/Y fields for the picked box (WCAG 2.2 SC 2.5.7: a single-pointer alternative to dragging). */
export function LayoutPositionFields({ draft, iri, t }: { draft: LayoutDraft; iri: Iri; t: AisepT }) {
	const session = draft.session;
	const at = session ? draftPosition(session, iri) : undefined;
	if (!session || !at) return null;
	const set = (axis: "x" | "y", raw: string) => {
		const value = Number(raw);
		if (raw.trim() === "" || !Number.isFinite(value)) return;
		const to = { ...at, [axis]: value };
		draft.move(iri, to);
		draft.announce(t("views.layout.movedAnnounce", { label: localName(iri), x: layoutCoord(to.x), y: layoutCoord(to.y) }));
	};
	return (
		<fieldset className="flex flex-col gap-1">
			<legend className="pb-1 font-semibold text-foreground">{t("views.layout.position")}</legend>
			<div className="flex gap-2">
				{(["x", "y"] as const).map((axis) => (
					<label key={axis} className="flex items-center gap-1 text-muted-foreground">
						{t(axis === "x" ? "views.layout.x" : "views.layout.y")}
						<Input
							type="number"
							min={0}
							max={20000}
							step={1}
							value={at[axis]}
							onChange={(event) => set(axis, event.target.value)}
							className="h-7 w-24 text-xs"
						/>
					</label>
				))}
			</div>
		</fieldset>
	);
}
