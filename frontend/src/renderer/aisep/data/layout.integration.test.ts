// @vitest-environment node
// ADR-032 P3 S4 exit (design §11, §12 "e2e"): against a REAL AISEP MCP Server with view_set_layout, save a layout on a
// throwaway branch and check the commit holds that one file. Needs AISEP_ROOT (as mcp-client.integration.test.ts);
// skipped without it, and skips itself on a server before P3 (no `layout` in model_render_view's result).
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AisepToolError, type AisepModelClient, type RenderedSvgView } from "./client";
import { layoutBoxes, layoutEtag, layoutOf } from "./layout";
import { AISEP_ROOT, M, git, makeRepo, startServer, type LiveServer } from "./live-server";
import { McpModelClient } from "./mcp-client";

const VIEW = `${M}view-quote-approval-app-usage`;
const BRANCH = "feat/layout";

describe.skipIf(!AISEP_ROOT)("view_set_layout against a real AISEP MCP Server", () => {
	let base: string;
	let wt: string;
	let server: LiveServer;
	let client: AisepModelClient;

	beforeAll(async () => {
		let repo: string;
		({ base, repo } = makeRepo());
		wt = join(base, "wt");
		git(repo, "worktree", "add", "-q", "-b", BRANCH, wt);
		server = await startServer(repo, "workbench", base);
		client = new McpModelClient(server.url);
	}, 60_000);

	afterAll(() => {
		server?.proc.kill();
		if (base) rmSync(base, { recursive: true, force: true });
	});

	it("drags one box, saves on the branch, and commits only the layout file; main stays read-only", async (ctx) => {
		const drawn = (await client.renderView({ view: VIEW, ref: BRANCH }, { timeoutMs: 120_000 })) as RenderedSvgView;
		if (!drawn.layout || !drawn.origin) return ctx.skip(); // a server before ADR-032 P3
		expect(drawn.layout.etag).toBe("absent");
		const boxes = layoutBoxes(drawn.hits ?? [], drawn.origin);
		const [first] = Object.keys(boxes);
		const layout = layoutOf(VIEW, boxes, { [first]: { x: boxes[first].x + 8, y: boxes[first].y } });
		const saved = await client.setLayout({ view: VIEW, branch: BRANCH, layout, ifMatch: drawn.layout.etag });
		expect(saved.commit).toMatch(/^[0-9a-f]{40}$/);
		// Our canonical bytes are the server's: the etag it reports is the hash we compute.
		expect(saved.etag).toBe(await layoutEtag(layout));
		expect(git(wt, "show", "--name-only", "--format=", "HEAD")).toBe(drawn.layout.path);
		const redrawn = (await client.renderView({ view: VIEW, ref: BRANCH }, { timeoutMs: 120_000 })) as RenderedSvgView;
		expect(redrawn.layout).toMatchObject({ etag: saved.etag, source: "file" });
		// The old etag is stale now: CONFLICT, with currentEtag = our content (the client takes that as saved).
		const replay = await client.setLayout({ view: VIEW, branch: BRANCH, layout, ifMatch: drawn.layout.etag }).catch((e: unknown) => e);
		expect(replay).toBeInstanceOf(AisepToolError);
		expect(replay).toMatchObject({ code: "CONFLICT", details: { reason: "if-match-failed", currentEtag: saved.etag } });
		const onMain = await client.setLayout({ view: VIEW, branch: "main", layout, ifMatch: "absent" }).catch((e: unknown) => e);
		expect(onMain).toMatchObject({ code: "INVALID_ARGUMENT", details: { reason: "protected-branch" } });
	}, 300_000);
});
