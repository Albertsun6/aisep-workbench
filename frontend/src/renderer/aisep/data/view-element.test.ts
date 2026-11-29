import { describe, expect, it } from "vitest";
import { elementDetailsQuery, elementViewsQuery, isSparqlIri } from "./view-element";

describe("isSparqlIri", () => {
	it("accepts an absolute IRI and rejects what the SPARQL IRIREF production excludes", () => {
		expect(isSparqlIri("https://example.org/m#quoteApp")).toBe(true);
		for (const bad of ["quoteApp", "https://e.org/a b", "https://e.org/a>", "https://e.org/a\u0001", "https://e.org/a\u001f"]) {
			expect(isSparqlIri(bad), JSON.stringify(bad)).toBe(false);
		}
	});

	it("is what the queries refuse an IRI by, as INVALID_IRI", () => {
		for (const query of [elementDetailsQuery, elementViewsQuery]) {
			expect(() => query("https://e.org/a>")).toThrow(expect.objectContaining({ code: "INVALID_IRI" }));
		}
	});
});
