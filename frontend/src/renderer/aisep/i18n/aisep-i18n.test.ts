import { describe, expect, it } from "vitest";
import { APP_LOCALES, appI18n } from "../../i18n";
import { createLazyAppI18n } from "../../i18n/instance";
import jaMessages from "../../i18n/ja.json";
import zhMessages from "../../i18n/zh-CN.json";
import { AISEP_NS, aisepCatalogs, aisepFixedT, registerAisepCatalogs } from "./index";

const englishKeys = Object.keys(aisepCatalogs.en).sort();
const variables = (value: string) => [...value.matchAll(/{{\s*(\w+)\s*}}/g)].map((match) => match[1]).sort();

describe("AISEP i18n namespace", () => {
	it("has every English key, non-empty, with matching interpolation variables, in every app locale", () => {
		for (const locale of APP_LOCALES) {
			const catalog = aisepCatalogs[locale];
			expect(Object.keys(catalog).sort(), locale).toEqual(englishKeys);
			for (const key of englishKeys) {
				const value = catalog[key as keyof typeof catalog];
				expect(value.trim(), `${locale} ${key}`).not.toBe("");
				expect(variables(value), `${locale} ${key}`).toEqual(variables(aisepCatalogs.en[key as keyof typeof catalog]));
			}
		}
	});

	// What a decision is about must be read in the approver's language: the English text must not stand in for it.
	// So must why the workspace's model files cannot be listed in full (a path, a directory, a file or a rule file, cannot be
	// entered, read or told present or not: EACCES, ELOOP, EMFILE, EIO, "unknown" …) and what to do for each error.
	it("translates what a gate preselects, what a release decides on and why the workspace cannot be read in every locale", () => {
		const keys = englishKeys.filter((key) =>
			/^gate\.approval\.(approves|others|gateNone|reapprove|elaboration\.|versions|facts|version\.|release(Approves|Versions|NoVersions|VersionsFailed)$)|^section\.gates\.(at\.|homesUnknown)|^error\.reason\.unlistable(Rules)?$|^section\.aiActivity\.changed\.unlistable(Rules)?$|^error\.unlistableRemedy\./.test(key),
		) as (keyof typeof aisepCatalogs.en)[];
		expect(keys).toHaveLength(37);
		for (const locale of APP_LOCALES) {
			if (locale === "en") continue;
			for (const key of keys) expect(aisepCatalogs[locale][key], `${locale} ${key}`).not.toBe(aisepCatalogs.en[key]);
		}
	});

	// aisep AGENTS.md, layout-only PRs, condition 4: an edge-crosses-node warning alone does not need review before merge.
	it("names, in every locale, the rule whose warnings alone do not send a saved layout to review", () => {
		for (const locale of APP_LOCALES) {
			expect(aisepCatalogs[locale]["views.layout.savedWarnings"], locale).toContain("[edge-crosses-node]");
		}
	});

	it("registers on the app instance without touching the upstream translation namespace", () => {
		expect(appI18n.getResource("zh-CN", AISEP_NS, "section.gates.title")).toBe("待批准关口");
		expect(appI18n.getResource("en", "translation", "section.gates.title")).toBeUndefined();
	});

	it("falls back to English within the aisep namespace", () => {
		const t = aisepFixedT(appI18n, "zh-CN");
		appI18n.removeResourceBundle("zh-CN", AISEP_NS);
		appI18n.addResourceBundle("zh-CN", AISEP_NS, { "nav.title": "AISEP" });
		expect(t("page.title")).toBe(aisepCatalogs.en["page.title"]);
		registerAisepCatalogs();
		expect(t("page.title")).toBe(aisepCatalogs["zh-CN"]["page.title"]);
	});

	it("does not stop the lazy backend from loading the upstream catalog on language change", async () => {
		const instance = createLazyAppI18n();
		registerAisepCatalogs(instance);
		await instance.changeLanguage("ja");
		expect(instance.t("settings.general")).toBe(jaMessages["settings.general"]);
		expect(aisepFixedT(instance, "ja")("nav.title")).toBe(aisepCatalogs.ja["nav.title"]);
		// The backend ignores the namespace; the pre-registered bundle must not be overwritten by the full catalog.
		expect(instance.getResource("ja", AISEP_NS, "settings.general")).toBeUndefined();
		await instance.changeLanguage("zh-CN");
		expect(instance.t("settings.general")).toBe(zhMessages["settings.general"]);
	});
});
