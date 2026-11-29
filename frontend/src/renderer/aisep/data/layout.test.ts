import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { BranchesResult, RenderedView } from "./client";
import { layoutBoxes, layoutCoord, layoutEditability, layoutEtag, layoutOf, layoutText } from "./layout";

const V = "https://aisep.example/model/procurement/view-quote-approval-app-usage";
const M = "https://aisep.example/model/procurement/";

describe("layout file bytes (design §6.1 dumps)", () => {
	it("writes the server's canonical text: code point key order, one node per line, ASCII escapes, one newline", () => {
		// Expected bytes written out by hand, not produced by layoutText (design T4).
		const layout = layoutOf(
			V,
			{
				[`${M}b`]: { x: 300, y: 160, w: 160, h: 70 },
				[`${M}a`]: { x: 12, y: 40, w: 160, h: 80 },
				[`${M}é\u007f`]: { x: 0, y: 0, w: 0, h: 0 },
				[`${M}\u{1f600}`]: { x: 1, y: 2, w: 3, h: 4 },
				[`${M}￿`]: { x: 5, y: 6, w: 7, h: 8 },
			},
			{},
		);
		expect(layoutText(layout)).toBe(
			"{\n" +
				'  "format": "aisep-layout/1",\n' +
				'  "nodes": {\n' +
				`    "${M}a": {"h": 80, "w": 160, "x": 12, "y": 40},\n` +
				`    "${M}b": {"h": 70, "w": 160, "x": 300, "y": 160},\n` +
				`    "${M}\\u00e9\\u007f": {"h": 0, "w": 0, "x": 0, "y": 0},\n` +
				// U+FFFF sorts before U+1F600 by code point (UTF-16 order would put the surrogate pair first).
				`    "${M}\\uffff": {"h": 8, "w": 7, "x": 5, "y": 6},\n` +
				`    "${M}\\ud83d\\ude00": {"h": 4, "w": 3, "x": 1, "y": 2}\n` +
				"  },\n" +
				`  "view": "${V}"\n` +
				"}\n",
		);
		expect(layoutText({ format: "aisep-layout/1", nodes: {}, view: V })).toBe(
			`{\n  "format": "aisep-layout/1",\n  "nodes": {},\n  "view": "${V}"\n}\n`,
		);
	});

	it("hashes those bytes as the server's etag (sha256, lowercase hex)", async () => {
		const layout = layoutOf(V, { [`${M}a`]: { x: 12, y: 40, w: 160, h: 80 } }, {});
		const text = `{\n  "format": "aisep-layout/1",\n  "nodes": {\n    "${M}a": {"h": 80, "w": 160, "x": 12, "y": 40}\n  },\n  "view": "${V}"\n}\n`;
		expect(await layoutEtag(layout)).toBe(createHash("sha256").update(text).digest("hex"));
	});
});

describe("layout boxes and the saved snapshot", () => {
	it("keeps only element hits, in diagram coordinates (hit − origin), as integers in the server's bounds", () => {
		const boxes = layoutBoxes(
			[
				{ iri: `${M}sys`, kind: "boundary", x: 10, y: 10, width: 300, height: 200 },
				{ iri: `${M}app`, kind: "element", x: 40.4, y: 40.6, width: 120.5, height: 60 },
				{ iri: `${M}app`, kind: "element", x: 900, y: 900, width: 1, height: 1 },
				{ iri: `${M}far`, kind: "element", x: 5, y: 99999, width: 9000, height: 10 },
			],
			{ x: 20, y: 30 },
		);
		expect(boxes).toEqual({
			[`${M}app`]: { x: 20, y: 11, w: 121, h: 60 },
			[`${M}far`]: { x: 0, y: 20000, w: 4000, h: 10 },
		});
	});

	it("writes every box, the moved ones at their draft place", () => {
		const base = { [`${M}a`]: { x: 0, y: 0, w: 10, h: 10 }, [`${M}b`]: { x: 50, y: 0, w: 10, h: 10 } };
		expect(layoutOf(V, base, { [`${M}b`]: { x: 64.4, y: -3 } }).nodes).toEqual({
			[`${M}a`]: { x: 0, y: 0, w: 10, h: 10 },
			[`${M}b`]: { x: 64, y: 0, w: 10, h: 10 },
		});
	});

	it("snaps to the 8-unit grid only when asked", () => {
		expect(layoutCoord(61, true)).toBe(64);
		expect(layoutCoord(59, true)).toBe(56);
		expect(layoutCoord(61)).toBe(61);
		expect(layoutCoord(-5, true)).toBe(0);
	});
});

describe("which refs can edit a layout (design §7)", () => {
	const branches: BranchesResult = {
		branches: [
			{ branch: "main", head: "a".repeat(40), remoteHead: null, unpushed: false, mergedIntoMain: true, hasModelChanges: false },
			{ branch: "feat/x", head: "b".repeat(40), remoteHead: null, unpushed: false, mergedIntoMain: false, hasModelChanges: true },
		],
		main: { ref: "refs/remotes/origin/main", commit: "a".repeat(40) },
	};
	const declared = {
		title: "t",
		notation: "archimate",
		elementCount: 1,
		relationshipCount: 0,
		warnings: [],
		source: { repo: "r", ref: null, commit: null },
		svg: "<svg/>",
		origin: { x: 20, y: 30 },
		layout: { path: "models/p/views/v.layout.json", etag: "absent", source: "auto" },
	} satisfies RenderedView;

	it("edits only on a local branch other than main", () => {
		expect(layoutEditability("feat/x", branches, declared)).toEqual({ kind: "editable", branch: "feat/x" });
		expect(layoutEditability(undefined, branches, declared)).toEqual({ kind: "worktree" });
		expect(layoutEditability("refs/remotes/origin/main", branches, declared)).toEqual({ kind: "main" });
		expect(layoutEditability("main", branches, declared)).toEqual({ kind: "main" });
		expect(layoutEditability("1cac09cbec36a695311081f4876677f73a41229c", branches, declared)).toEqual({ kind: "snapshot" });
	});

	it("does not call a ref a snapshot when the branch list is unavailable", () => {
		expect(layoutEditability("feat/x", undefined, declared)).toEqual({ kind: "none" });
		expect(layoutEditability("main", undefined, declared)).toEqual({ kind: "main" });
	});

	it("does not offer editing without the P3 fields (projections, servers before P3, BPMN)", () => {
		const { layout: _layout, ...projection } = declared;
		expect(layoutEditability("feat/x", branches, projection)).toEqual({ kind: "none" });
		const { origin: _origin, ...beforeP3 } = declared;
		expect(layoutEditability("feat/x", branches, beforeP3)).toEqual({ kind: "none" });
		expect(
			layoutEditability("feat/x", branches, { ...declared, format: "bpmn-xml", content: "<x/>", svg: undefined } as unknown as RenderedView),
		).toEqual({ kind: "none" });
	});
});
