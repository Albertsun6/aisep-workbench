// Layout editing for declared ArchiMate/C4 views (ADR-032 P3; aisep coordination design-view-layout-p3 §3, §6.1, §7).
// Pure functions only: the draft lives in the page (ADR-013: unsaved drags never leave the client).
import type { BranchesResult, Iri, LayoutBox, LayoutPoint, RenderedView, ViewHit, ViewLayout } from "./client";

export const LAYOUT_FORMAT = "aisep-layout/1";
/** Drags snap to this many diagram units (Alt turns it off for one drag); arrow keys move this far, Shift+arrow 5×. */
export const LAYOUT_GRID = 8;
export const LAYOUT_STEP_LARGE = 40;
/** The server's bounds (design §6.1): 0 ≤ x, y ≤ 20000; 0 ≤ w, h ≤ 4000. */
export const LAYOUT_COORD_MAX = 20_000;
export const LAYOUT_SIZE_MAX = 4_000;

function clamp(value: number, max: number): number {
	return Math.min(max, Math.max(0, Math.round(value)));
}

/** A coordinate the server accepts: an integer in [0, 20000]; `snap` rounds it to the grid first. */
export function layoutCoord(value: number, snap = false): number {
	return clamp(snap ? Math.round(value / LAYOUT_GRID) * LAYOUT_GRID : value, LAYOUT_COORD_MAX);
}

/**
 * The movable boxes of a rendered view, in diagram coordinates: every `kind: "element"` hit (a boundary's box follows
 * its children and is not stored, design §0 assumption 2). The first hit of an IRI wins.
 */
export function layoutBoxes(hits: ViewHit[], origin: LayoutPoint): Record<Iri, LayoutBox> {
	const boxes: Record<Iri, LayoutBox> = {};
	for (const hit of hits) {
		if (hit.kind !== "element" || hit.iri in boxes) continue;
		boxes[hit.iri] = {
			x: layoutCoord(hit.x - origin.x),
			y: layoutCoord(hit.y - origin.y),
			w: clamp(hit.width, LAYOUT_SIZE_MAX),
			h: clamp(hit.height, LAYOUT_SIZE_MAX),
		};
	}
	return boxes;
}

/** The file to save: a full snapshot of every element box (design §0 assumption 7), the moved ones at their new place. */
export function layoutOf(view: Iri, base: Record<Iri, LayoutBox>, moves: Record<Iri, LayoutPoint>): ViewLayout {
	const nodes: Record<Iri, LayoutBox> = {};
	for (const [iri, box] of Object.entries(base)) {
		const moved = moves[iri];
		nodes[iri] = moved ? { ...box, x: layoutCoord(moved.x), y: layoutCoord(moved.y) } : { ...box };
	}
	return { format: LAYOUT_FORMAT, nodes, view };
}

/** Code point order, as Python's sorted() on str (UTF-16 order differs outside the BMP). */
function byCodePoint(a: string, b: string): number {
	const x = [...a];
	const y = [...b];
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const d = (x[i].codePointAt(0) as number) - (y[i].codePointAt(0) as number);
		if (d !== 0) return d;
	}
	return x.length - y.length;
}

/** json.dumps(..., ensure_ascii=True) of one string: everything outside printable ASCII as lowercase \uXXXX. */
function jsonString(value: string): string {
	return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * The server's canonical bytes for a layout (design §6.1 `dumps`): keys in code point order, one node per line, ASCII
 * only, one trailing newline. Used only to recognise a CONFLICT whose currentEtag is our own content (a retried save).
 */
export function layoutText(layout: ViewLayout): string {
	const iris = Object.keys(layout.nodes).sort(byCodePoint);
	const node = (box: LayoutBox) => `{"h": ${box.h}, "w": ${box.w}, "x": ${box.x}, "y": ${box.y}}`;
	const nodes =
		iris.length === 0
			? `  "nodes": {},`
			: `  "nodes": {\n${iris.map((iri) => `    ${jsonString(iri)}: ${node(layout.nodes[iri])}`).join(",\n")}\n  },`;
	return `{\n  "format": ${jsonString(layout.format)},\n${nodes}\n  "view": ${jsonString(layout.view)}\n}\n`;
}

/** sha256 of the canonical bytes, as the server's etag. */
export async function layoutEtag(layout: ViewLayout): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(layoutText(layout)));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether the layout of this rendered view can be edited on the picked ref (design §7):
 * - none: not a declared ArchiMate/C4 view (no `layout` field), a server before P3 (no `origin`), or no branch list;
 * - worktree: the server's checkout; view_set_layout needs a branch name;
 * - main: the default branch is read-only (ADR-032 第 7 款①);
 * - snapshot: an approval's headCommit (or any ref that is not a local branch);
 * - editable: a local branch other than main.
 */
export type LayoutEditability =
	| { kind: "none" | "worktree" | "main" | "snapshot" }
	| { kind: "editable"; branch: string };

export function layoutEditability(ref: string | undefined, branches: BranchesResult | undefined, view: RenderedView): LayoutEditability {
	if (view.format === "bpmn-xml" || !view.layout || !view.origin) return { kind: "none" };
	if (ref === undefined) return { kind: "worktree" };
	const main = branches?.main.ref ?? "main";
	const mainName = main.replace(/^refs\/(heads|remotes\/[^/]+)\//, "");
	if (ref === main || ref === mainName) return { kind: "main" };
	// Without the branch list (still loading, or it failed) nothing says whether the ref is a branch or a snapshot.
	if (!branches) return { kind: "none" };
	if (branches?.branches.some((b) => b.branch === ref)) return { kind: "editable", branch: ref };
	return { kind: "snapshot" };
}
