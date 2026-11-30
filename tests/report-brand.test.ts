import { describe, expect, it } from "vitest";
import fixture from "./fixtures/utm-kl-2024.json";
import { sampleSettings } from "./report-render.test";
import { mergeEmissionFactorsWithLocalDefinitions } from "@/lib/emission-factor-sync";
import { defaultUserBrand, MIN_PRINT_DPI, printDpi, sanitizeUserBrand, type UserBrand } from "@/lib/report/brand";
import { buildReportContext } from "@/lib/report/build-context";
import { renderReportHtml } from "@/lib/report/render";
import type { ActivityRecord, FactorRecord } from "@/lib/report/types";

const context = buildReportContext({
  reportingYear: 2024,
  activities: fixture.activities as ActivityRecord[],
  factors: mergeEmissionFactorsWithLocalDefinitions(fixture.dbFactors as never) as unknown as FactorRecord[],
  masterlist: [],
  settings: {
    ...sampleSettings,
    organisation_name: "PARC Subang Jaya",
    campus_name: "PARC Subang Jaya",
    organisation_profile: "PARC is a mixed-use development in Subang Jaya.",
    sites_included: "PARC Subang Jaya",
  },
});

// 1x1 transparent PNG.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const parc: UserBrand = {
  ...defaultUserBrand(),
  name: "PARC Subang Jaya",
  tagline: "Live, work & play",
  font: "Montserrat",
  coverStyle: "band",
  colours: { primary: "#0B5D3B", accent: "#E07A1F", dark: "#1E2B26", neutral: "#C5CEC9", light: "#EFF4F1" },
  scopeColours: ["#0B5D3B", "#E07A1F", "#8FA39A"],
  images: { logo_colour: PNG },
};

describe("user report templates", () => {
  it("cleans brand kits: unknown fonts, styles and bad colours fall back to defaults", () => {
    const cleaned = sanitizeUserBrand({ name: "  A   B ", font: "Comic Sans", coverStyle: "spiral", colours: { primary: "red", accent: "#abcdef" } });
    expect(cleaned.name).toBe("A B");
    expect(cleaned.font).toBe("Poppins");
    expect(cleaned.coverStyle).toBe("diagonal");
    expect(cleaned.colours.primary).toBe(defaultUserBrand().colours.primary);
    expect(cleaned.colours.accent).toBe("#ABCDEF");
  });

  it("rejects images that are not PNG, JPEG or WebP data URIs", () => {
    expect(() => sanitizeUserBrand({ images: { cover_photo: "https://example.com/x.jpg" } })).toThrow(/PNG, JPEG or WebP/);
    expect(() => sanitizeUserBrand({ images: { cover_photo: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" } })).toThrow(/PNG, JPEG or WebP/);
  });

  it("applies the brand: images, colours, font, cover style and name", () => {
    const html = renderReportHtml(context, { mode: "final", brand: parc });
    expect(html).not.toMatch(/assets\/[a-z_]+\.(png|jpg)/);
    expect(html).not.toMatch(/Universiti Teknologi Malaysia|alt="UTM"|Innovating Solutions/);
    expect(html).toContain("--maroon:#0B5D3B;--red:#E07A1F");
    expect(html).toContain("family=Montserrat:wght@");
    expect(html).toContain('font-family:"Montserrat"');
    expect(html).toMatch(/^<body class="final cover-band logo-mono">/m);
    expect(html).toContain(PNG);
    expect(html).toContain('alt="PARC Subang Jaya"');
    // Missing photos get a stand-in in the brand colours.
    expect(html).toContain(encodeURIComponent('stop-color="#0B5D3B"'));
  });

  it("works out the print resolution of a photo in its place", () => {
    // A 1,400 px landscape photo stretched over the full cover height is too soft.
    expect(printDpi("cover_photo", "diagonal", 1400, 933)).toBe(80);
    expect(printDpi("cover_photo", "diagonal", 2600, 1733)).toBeGreaterThanOrEqual(148);
    expect(printDpi("gateway_photo", "diagonal", 1400, 933)).toBeGreaterThan(MIN_PRINT_DPI);
    expect(printDpi("logo_colour", "diagonal", 400, 120)).toBeGreaterThan(MIN_PRINT_DPI);
  });

  it("keeps the built-in UTM template when the user has none", () => {
    const html = renderReportHtml(context, { mode: "draft", brand: null });
    expect(html).toContain('alt="Universiti Teknologi Malaysia"');
    expect(html).toContain("--maroon:#7A1A2A");
    expect(html).toMatch(/^<body>/m);
  });
});
