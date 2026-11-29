// Layout editing on the views page (ADR-032 P3; aisep coordination design-view-layout-p3 §7). The draft is client-side
// only (ADR-013, ADR-032 第 7 款末句): nothing reaches the server until 「保存布局」, which writes one layout file with
// view_set_layout on a non-default branch. The SVG stays an <img>: links are redrawn by the server after the save.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
	/** Refused while that key's layout is being written: its answer must not meet a newer draft. */
	start: (session: Omit<LayoutSession, "moves">) => void;
	/** Refused while the draft is being saved: what was sent is what the answer is about. */
	move: (iri: Iri, to: LayoutPoint) => void;
	/** Drops the draft if it is that session's (a save may return after the user moved on). */
	discard: (key: string) => void;
	/** Leaving a view or ref: drops its draft, and what its last write said, which the user has seen. */
	leave: (key: string) => void;
	/**
	 * Writes under way and what each one said, by session key, so that they outlive the bar: the user may look at
	 * another view, or come back, before the server answers.
	 */
	isBusy: (key: string) => boolean;
	/** What it is busy with. */
	busyWith: (key: string) => LayoutBusy | undefined;
	/** Some write has no answer yet. */
	writing: boolean;
	setBusy: (key: string, busy: LayoutBusy | undefined) => void;
	results: Readonly<Record<string, LayoutResult>>;
	setResult: (key: string, result: LayoutResult | undefined) => void;
	/** The aria-live text of one session: moves, saves, conflicts. */
	announcement: (key: string) => string;
	announce: (key: string, text: string) => void;
}

/** A write without an answer, or the redraw after it: until then the old drawing (and its etag) is on screen. */
export type LayoutBusy = "write" | "redraw";

/** What a write said. A refusal names its view and branch: it may come when another view is on screen. */
export type LayoutResult =
	| { kind: "saved"; warnings: number }
	| { kind: "rejected"; message: ReactNode; title: string; branch: string }
	| { kind: "conflict"; title: string; branch: string };

export function localName(iri: string): string {
	return iri.replace(/^.*[#/](?=[^#/]+$)/, "");
}

/** Where a box is in the draft, in diagram coordinates. */
export function draftPosition(session: LayoutSession, iri: Iri): LayoutPoint | undefined {
	return session.moves[iri] ?? session.base[iri];
}

/** An element's name on screen: its label, with the local name when another of `among` has the same; else the local name. */
export function elementName(iri: Iri, labels: ReadonlyMap<Iri, string>, among: Iri[]): string {
	const label = labels.get(iri);
	if (!label) return localName(iri);
	return among.some((other) => other !== iri && labels.get(other) === label) ? `${label} (${localName(iri)})` : label;
}

interface LayoutState {
	session?: LayoutSession;
	busy: Readonly<Record<string, LayoutBusy>>;
	results: Readonly<Record<string, LayoutResult>>;
	announcement: { key: string; text: string };
}

function without<V>(record: Readonly<Record<string, V>>, key: string): Readonly<Record<string, V>> {
	const { [key]: _, ...rest } = record;
	return rest;
}

const NO_ANNOUNCEMENT = { key: "", text: "" };

export function useLayoutDraft(): LayoutDraft {
	const [state, setState] = useState<LayoutState>({ busy: {}, results: {}, announcement: NO_ANNOUNCEMENT });
	const { session } = state;
	const actions = useMemo(
		() => ({
			start: (next: Omit<LayoutSession, "moves">) =>
				setState((s) => (s.busy[next.key] ? s : { ...s, session: { ...next, moves: {} } })),
			move: (iri: Iri, to: LayoutPoint) =>
				setState((s) => {
					if (!s.session || s.busy[s.session.key] || !(iri in s.session.base)) return s;
					const point = { x: layoutCoord(to.x), y: layoutCoord(to.y) };
					return { ...s, session: { ...s.session, moves: { ...s.session.moves, [iri]: point } } };
				}),
			discard: (key: string) => setState((s) => (s.session?.key === key ? { ...s, session: undefined } : s)),
			leave: (key: string) =>
				setState((s) => ({
					...s,
					session: s.session?.key === key ? undefined : s.session,
					results: without(s.results, key),
					announcement: NO_ANNOUNCEMENT,
				})),
			setBusy: (key: string, busy: LayoutBusy | undefined) =>
				setState((s) => ({ ...s, busy: busy ? { ...s.busy, [key]: busy } : without(s.busy, key) })),
			setResult: (key: string, result: LayoutResult | undefined) =>
				setState((s) => ({ ...s, results: result ? { ...s.results, [key]: result } : without(s.results, key) })),
			announce: (key: string, text: string) => setState((s) => ({ ...s, announcement: { key, text } })),
		}),
		[],
	);
	const dirty = useMemo(
		() =>
			session !== undefined &&
			Object.entries(session.moves).some(([iri, p]) => p.x !== session.base[iri].x || p.y !== session.base[iri].y),
		[session],
	);
	return {
		...actions,
		session,
		dirty,
		isBusy: (key) => state.busy[key] !== undefined,
		busyWith: (key) => state.busy[key],
		writing: Object.values(state.busy).includes("write"),
		results: state.results,
		announcement: (key) => (state.announcement.key === key ? state.announcement.text : ""),
	};
}

/** The reasons of a refused save (design §3.1), each with copy that says what to do; the draft is kept. */
function rejectionMessage(error: AisepToolError, name: (iri: Iri) => string, t: AisepT): ReactNode {
	const details = error.details ?? {};
	const reason = typeof details.reason === "string" ? details.reason : "";
	// The IRIs a geometry refusal names (view_set_layout's details.iris, in message order).
	const iris = Array.isArray(details.iris) ? details.iris.filter((i): i is string => typeof i === "string").map(name) : [];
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
	fetching,
	editability,
	name,
	reload,
	onChooseRef,
	t,
}: {
	client: AisepModelClient;
	draft: LayoutDraft;
	sessionKey: string;
	viewIri: Iri;
	rendered: RenderedSvgView;
	/** The drawing on screen is being read again: neither it nor its etag is to start from. */
	fetching: boolean;
	editability: LayoutEditability;
	/** An element's name, for the refusals that name elements. */
	name: (iri: Iri) => string;
	reload: () => Promise<RenderedSvgView | undefined>;
	onChooseRef: () => void;
	t: AisepT;
}) {
	const [confirmRestore, setConfirmRestore] = useState(false);
	const busy = draft.isBusy(sessionKey);
	const result = draft.results[sessionKey];
	const editing = draft.session?.key === sessionKey;
	// False once this bar is gone (another view or ref): a late answer must not start an edit there.
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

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

	/** Not a regular file (a symlink, say): view_set_layout refuses every write to it (design §3.1 unsafe-path). */
	const unsafe = rendered.layout?.etag === "unsafe";

	const write = async (layout: ReturnType<typeof layoutOf> | null, ifMatch: string) => {
		draft.setBusy(sessionKey, "write");
		draft.setResult(sessionKey, undefined);
		setConfirmRestore(false);
		try {
			const outcome = await send(layout, ifMatch);
			draft.setResult(sessionKey, outcome);
			if (outcome.kind === "conflict") draft.announce(sessionKey, t("views.layout.conflictAnnounce"));
			if (outcome.kind === "saved") {
				draft.discard(sessionKey);
				draft.announce(sessionKey, t("views.layout.savedAnnounce"));
				draft.setBusy(sessionKey, "redraw");
				await reload(); // editing again needs the new drawing's etag
			}
		} finally {
			draft.setBusy(sessionKey, undefined);
		}
	};
	const send = async (layout: ReturnType<typeof layoutOf> | null, ifMatch: string): Promise<LayoutResult> => {
		const about = { title: rendered.title, branch };
		try {
			const { warnings } = await client.setLayout({ view: viewIri, branch, layout, ifMatch });
			return { kind: "saved", warnings: warnings.length };
		} catch (error) {
			if (!(error instanceof AisepToolError)) {
				return { kind: "rejected", message: <AisepErrorText k="views.layout.saveError" error={error} />, ...about };
			}
			if (error.code !== "CONFLICT" || error.details?.reason !== "if-match-failed") {
				return { kind: "rejected", message: rejectionMessage(error, name, t), ...about };
			}
			// A retried save: the file on the branch is already what we sent (design §3.1), not someone else's; for a
			// restore that is no file at all.
			const ours = layout ? await layoutEtag(layout) : "absent";
			return error.details.currentEtag === ours ? { kind: "saved", warnings: 0 } : { kind: "conflict", ...about };
		}
	};
	const save = () => {
		const session = draft.session;
		if (session?.key !== sessionKey) return;
		void write(layoutOf(session.view, session.base, session.moves), session.etag);
	};
	const loadTheirs = async (reedit: boolean) => {
		draft.discard(sessionKey);
		draft.setResult(sessionKey, undefined);
		draft.setBusy(sessionKey, "redraw");
		const fresh = await reload().finally(() => draft.setBusy(sessionKey, undefined));
		if (reedit && fresh && mounted.current) begin(fresh);
	};

	return (
		<div className="flex flex-col gap-1 border-b border-border px-4 py-1 text-xs">
			<div className="flex flex-wrap items-center gap-2">
				{editing ? (
					<>
						<Button size="sm" disabled={busy || !draft.dirty} onClick={save}>
							{t("views.layout.save")}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							disabled={busy}
							onClick={() => (draft.discard(sessionKey), draft.setResult(sessionKey, undefined))}
						>
							{t("views.layout.discard")}
						</Button>
						<span className="text-muted-foreground">{t("views.layout.editingHint")}</span>
					</>
				) : (
					<Button variant="outline" size="sm" disabled={busy || fetching || unsafe} onClick={() => (draft.setResult(sessionKey, undefined), begin(rendered))}>
						{t("views.layout.edit")}
					</Button>
				)}
				{rendered.layout?.source !== "auto" ? (
					<Button
						variant="ghost"
						size="sm"
						disabled={busy || fetching || unsafe}
						onClick={() => (draft.setResult(sessionKey, undefined), setConfirmRestore(true))}
					>
						{t("views.layout.restoreAuto")}
					</Button>
				) : null}
				<span className="text-muted-foreground">{t("views.layout.branch", { branch })}</span>
				{busy ? (
					<span className="text-muted-foreground">
						{t(draft.busyWith(sessionKey) === "redraw" ? "views.rendering" : "views.layout.saving")}
					</span>
				) : null}
			</div>
			{unsafe ? (
				<p role="note" className="text-warning">
					{t("views.layout.unsafe")}
				</p>
			) : null}
			<p role="status" aria-live="polite" className="sr-only">
				{draft.announcement(sessionKey)}
			</p>
			{confirmRestore ? (
				<div role="alertdialog" aria-label={t("views.layout.restoreAuto")} className="flex flex-wrap items-center gap-2">
					<span>{t("views.layout.restoreConfirm")}</span>
					<Button
						size="sm"
						variant="destructive"
						disabled={busy || fetching}
						onClick={() => void write(null, draft.session?.key === sessionKey ? draft.session.etag : (rendered.layout?.etag ?? "absent"))}
					>
						{t("views.layout.restoreYes")}
					</Button>
					<Button variant="ghost" size="sm" onClick={() => setConfirmRestore(false)}>
						{t("views.layout.cancel")}
					</Button>
				</div>
			) : null}
			{result?.kind === "conflict" ? (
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
			{result?.kind === "rejected" ? (
				<p role="alert" className="break-words text-destructive">
					{result.message}
				</p>
			) : null}
			{result?.kind === "saved" ? (
				<div role="note" className="flex flex-col gap-1">
					<p className="text-foreground">{t("views.layout.saved")}</p>
					{result.warnings > 0 ? <p className="text-warning">{t("views.layout.savedWarnings")}</p> : null}
				</div>
			) : null}
		</div>
	);
}

/** The side panel's X/Y fields for the picked box (WCAG 2.2 SC 2.5.7: a single-pointer alternative to dragging). */
export function LayoutPositionFields({
	draft,
	iri,
	labels,
	t,
}: {
	draft: LayoutDraft;
	iri: Iri;
	labels: ReadonlyMap<Iri, string>;
	t: AisepT;
}) {
	const session = draft.session;
	const at = session ? draftPosition(session, iri) : undefined;
	/** What is being typed: an emptied or half-typed field keeps its text and moves nothing; leaving it shows the place. */
	const [typed, setTyped] = useState<{ axis: "x" | "y"; text: string }>();
	if (!session || !at) return null;
	const set = (axis: "x" | "y", raw: string) => {
		setTyped({ axis, text: raw });
		const value = Number(raw);
		if (raw.trim() === "" || !Number.isFinite(value)) return;
		const to = { ...at, [axis]: value };
		draft.move(iri, to);
		const label = elementName(iri, labels, Object.keys(session.base));
		draft.announce(session.key, t("views.layout.movedAnnounce", { label, x: layoutCoord(to.x), y: layoutCoord(to.y) }));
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
							value={typed?.axis === axis ? typed.text : at[axis]}
							disabled={draft.isBusy(session.key)}
							onBlur={() => setTyped(undefined)}
							onChange={(event) => set(axis, event.target.value)}
							className="h-7 w-24 text-xs"
						/>
					</label>
				))}
			</div>
		</fieldset>
	);
}
