import fs from "fs";
import path from "path";
import Handlebars from "handlebars";
import { DEFAULT_BRAND_ID, getBrand, TEMPLATE_IMAGE_PATHS, type Brand, type ImageSlot, type UserBrand } from "@/lib/report/brand";
import type { ReportContext } from "@/lib/report/build-context";
import { monthlyStackedChart, scopeBarChart } from "@/lib/report/charts";
import { NARRATIVE_KEYS, REQUIRED_SETTINGS, type NarrativeState, type ReportSettings } from "@/lib/report/types";

export const TEMPLATE_DIR = path.join(process.cwd(), "templates");
const TEMPLATE_FILE = path.join(TEMPLATE_DIR, "ghg_inventory_report.hbs");

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml" };

let compiled: Handlebars.TemplateDelegate | null = null;
const dataUris = new Map<string, string>();

function template() {
  if (!compiled || process.env.NODE_ENV !== "production") {
    compiled = Handlebars.compile(fs.readFileSync(TEMPLATE_FILE, "utf8"));
  }
  return compiled;
}

function dataUri(file: string) {
  let uri = dataUris.get(file);
  if (!uri) {
    const fullPath = path.join(TEMPLATE_DIR, "assets", file);
    uri = `data:${MIME[path.extname(file).toLowerCase()] || "application/octet-stream"};base64,${fs.readFileSync(fullPath).toString("base64")}`;
    dataUris.set(file, uri);
  }
  return uri;
}

// Everything the template needs from a brand, with every image as a data URI.
interface RenderBrand {
  name: string;
  tagline: string;
  font: string;
  coverStyle: string;
  monoLogo: boolean; // show the colour logo in white on the cover and back cover
  colours: Brand["colours"];
  scopeColours: [string, string, string];
  images: Record<ImageSlot, string>;
}

const xml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const svgUri = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

// Organisation name as a logo, for brand kits without a logo image.
function textLogo(name: string, fill: string) {
  const label = name || "Organisation";
  const width = Math.max(240, Math.round(label.length * 34));
  return svgUri(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="96" viewBox="0 0 ${width} 96"><text x="0" y="66" font-family="Poppins, Arial, sans-serif" font-size="56" font-weight="700" fill="${fill}">${xml(label)}</text></svg>`
  );
}

function taglineImage(tagline: string, fill: string) {
  if (!tagline) return svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>`);
  const width = Math.max(120, Math.round(tagline.length * 15));
  return svgUri(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="36" viewBox="0 0 ${width} 36"><text x="${width}" y="26" text-anchor="end" font-family="Poppins, Arial, sans-serif" font-size="24" font-weight="600" fill="${fill}">${xml(tagline)}</text></svg>`
  );
}

// Stand-in for a missing photo: a brand-colour gradient with a diagonal pattern.
function placeholderPhoto(from: string, to: string) {
  return svgUri(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600" viewBox="0 0 1200 1600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient><pattern id="p" width="80" height="80" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="40" height="80" fill="#fff" opacity=".06"/></pattern></defs><rect width="1200" height="1600" fill="url(#g)"/><rect width="1200" height="1600" fill="url(#p)"/></svg>`
  );
}

function utmBrand(): RenderBrand {
  const brand = getBrand(DEFAULT_BRAND_ID);
  const images = Object.fromEntries(
    (Object.keys(brand.images) as ImageSlot[]).map((slot) => [slot, dataUri(brand.images[slot])])
  ) as Record<ImageSlot, string>;
  return {
    name: brand.name,
    tagline: "Innovating Solutions",
    font: "Poppins",
    coverStyle: "diagonal",
    monoLogo: false,
    colours: brand.colours,
    scopeColours: brand.scopeColours,
    images,
  };
}

function userBrand(user: UserBrand, organisationName: string): RenderBrand {
  const { primary, accent, dark, neutral, light } = user.colours;
  const name = user.name || organisationName;
  const logoColour = user.images.logo_colour || textLogo(name, primary);
  return {
    name,
    tagline: user.tagline,
    font: user.font,
    coverStyle: user.coverStyle,
    monoLogo: !user.images.logo_white && Boolean(user.images.logo_colour),
    colours: { maroon: primary, red: accent, charcoal: dark, grey: neutral, mist: light },
    scopeColours: user.scopeColours,
    images: {
      logo_colour: logoColour,
      logo_white: user.images.logo_white || (user.images.logo_colour ? logoColour : textLogo(name, "#FFFFFF")),
      cover_photo: user.images.cover_photo || placeholderPhoto(primary, accent),
      gateway_photo: user.images.gateway_photo || placeholderPhoto(accent, primary),
      back_photo: user.images.back_photo || placeholderPhoto(dark, primary),
      tagline: user.images.tagline || taglineImage(user.tagline, primary),
    },
  };
}

// Swaps each template image path for the brand's image as a data URI, so the HTML is self-contained.
function embedImages(html: string, brand: RenderBrand) {
  return (Object.keys(TEMPLATE_IMAGE_PATHS) as ImageSlot[]).reduce(
    (output, slot) => output.split(TEMPLATE_IMAGE_PATHS[slot]).join(brand.images[slot]),
    html
  );
}

function brandStyle(brand: RenderBrand) {
  const { maroon, red, charcoal, grey, mist } = brand.colours;
  return `<style>:root{--maroon:${maroon};--red:${red};--charcoal:${charcoal};--grey:${grey};--mist:${mist};}</style>`;
}

// The template loads Poppins from Google Fonts; other fonts replace it in the link and body font.
function applyFont(html: string, font: string) {
  if (font === "Poppins") return html;
  return html
    .replace("family=Poppins:wght@", `family=${font.replace(/ /g, "+")}:wght@`)
    .replace('font-family:"Poppins"', `font-family:"${font}"`);
}

export type ReportMode = "draft" | "final";

// Renders the report HTML with the user's brand kit, or the UTM brand when there is none.
// Draft shows guide tags and instruction boxes; final hides them.
export function renderReportHtml(context: ReportContext, options: { mode: ReportMode; brand?: UserBrand | null }) {
  const brand = options.brand ? userBrand(options.brand, context.organisation_name) : utmBrand();
  const totals = context._totals;
  const html = template()({
    ...context,
    brand_name: brand.name,
    brand_tagline: brand.tagline,
    chart_scope_svg: scopeBarChart(
      [
        { label: "Scope 1 – Direct", value: totals.scope1 },
        { label: "Scope 2 – Electricity", value: totals.scope2 },
        { label: "Scope 3 – Other indirect", value: totals.scope3 },
      ],
      brand.scopeColours
    ),
    chart_monthly_svg: monthlyStackedChart(totals.monthlyByScope, brand.scopeColours),
  });

  const output = applyFont(embedImages(html, brand), brand.font).replace("</head>", `${brandStyle(brand)}\n</head>`);
  const classes = [
    options.mode === "final" ? "final" : "",
    brand.coverStyle !== "diagonal" ? `cover-${brand.coverStyle}` : "",
    brand.monoLogo ? "logo-mono" : "",
  ].filter(Boolean);
  // Anchored to the start of a line: the template's header comment also mentions <body>.
  return classes.length ? output.replace(/^<body>/m, `<body class="${classes.join(" ")}">`) : output;
}

// Lists what still blocks a final export: empty MANUAL fields, unapproved or empty AI fields,
// and Excluded boundary categories without a recorded reason.
// Every Excluded boundary category must have a recorded reason.
export function finalExportBlockers(
  settings: ReportSettings,
  narrative: NarrativeState,
  boundary: Array<{ scope_category: string; status: string; reason: string }> = []
): string[] {
  const missing = REQUIRED_SETTINGS.filter(({ key }) => !String(settings[key] || "").trim()).map(({ label }) => label);
  for (const row of boundary) {
    if (row.status === "Excluded" && !row.reason) missing.push(`Reason for excluding "${row.scope_category}"`);
  }
  for (const key of NARRATIVE_KEYS) {
    const value = narrative.fields[key];
    const label = `AI field "${key.replace(/_/g, " ")}"`;
    if (Array.isArray(value) ? value.length === 0 : !String(value || "").trim()) missing.push(`${label} is empty`);
    else if (!narrative.approved[key]) missing.push(`${label} is not approved`);
  }
  return missing;
}

export function reportFileName(settings: ReportSettings, year: number | string) {
  const clean = (value: string) => value.trim().replace(/[^A-Za-z0-9.]+/g, "_").replace(/^_|_$/g, "");
  return `GHG_Inventory_${clean(settings.organisation_name) || "Organisation"}_${year}_${clean(settings.report_version) || "1.0"}.pdf`;
}
