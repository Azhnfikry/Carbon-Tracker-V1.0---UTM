import { GoogleGenAI } from "@google/genai";
import { BRAND_FONTS, COVER_STYLES, IMAGE_SLOTS, sanitizeUserBrand, type ImageSlot, type UserBrand } from "@/lib/report/brand";

// AI suggestions for a report template from the user's brand material (slides, brand guide
// pages, logos, photos). The AI only fills in the brand kit; the user reviews it before saving.

export interface BrandSourceImage {
  name: string;
  dataUri: string; // reduced-size copy, PNG or JPEG
}

export interface BrandSuggestion {
  brand: UserBrand; // images empty; see slots
  slots: Partial<Record<ImageSlot, number>>; // index into the source images
  rationale: string;
}

const PHOTO_SLOTS: ImageSlot[] = ["logo_colour", "logo_white", "cover_photo", "gateway_photo", "back_photo"];

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    tagline: { type: "string" },
    font: { type: "string", enum: BRAND_FONTS },
    cover_style: { type: "string", enum: COVER_STYLES.map((style) => style.id) },
    primary: { type: "string" },
    accent: { type: "string" },
    dark: { type: "string" },
    neutral: { type: "string" },
    light: { type: "string" },
    scope1: { type: "string" },
    scope2: { type: "string" },
    scope3: { type: "string" },
    ...Object.fromEntries(PHOTO_SLOTS.map((slot) => [slot, { type: "integer" }])),
    rationale: { type: "string" },
  },
  required: ["name", "tagline", "font", "cover_style", "primary", "accent", "dark", "neutral", "light", "scope1", "scope2", "scope3", ...PHOTO_SLOTS, "rationale"],
};

const IMAGE_URI = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

export async function suggestBrand(images: BrandSourceImage[], notes: string, organisationName: string): Promise<BrandSuggestion> {
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is not configured.");

  const usable = images
    .map((image, index) => ({ index, name: image.name, match: IMAGE_URI.exec(image.dataUri) }))
    .filter((image): image is { index: number; name: string; match: RegExpExecArray } => Boolean(image.match));
  if (usable.length === 0) throw new Error("Add at least one image or PDF page.");

  const slotGuide = IMAGE_SLOTS.filter(({ slot }) => PHOTO_SLOTS.includes(slot))
    .map(({ slot, label, hint }) => `- ${slot} (${label}): ${hint}`)
    .join("\n");

  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model: "gemini-3-flash-preview",
    contents: [
      {
        parts: [
          {
            text: `You set up the visual brand of an A4 greenhouse gas inventory report from an organisation's brand material (presentation slides, brand guidelines, logos and photos). The report layout is fixed; you choose its brand settings.

Organisation (from the user's profile): ${organisationName || "unknown"}
User notes: ${notes || "none"}

Return:
- name: the organisation name as it should appear on the report.
- tagline: the organisation's slogan or tagline if one is shown, else "".
- font: the listed font closest to the material's typeface.
- cover_style: "diagonal" (diagonal colour panels over a photo), "fullbleed" (photo over the whole cover with a colour fade) or "band" (solid colour block with a photo band at the bottom). Pick what suits the material.
- primary (headings), accent (section tabs and cover panel), dark (table headers and back cover), neutral (thin lines, light grey), light (box backgrounds, very light tint): hex colours like #1A2B3C from the material's palette. Text on primary, accent and dark is white, so they must be dark enough for white text.
- scope1, scope2, scope3: three clearly distinguishable hex colours from the palette for the Scope 1/2/3 charts.
- For each image slot, the 0-based index of the best source image, or -1 if none fits:
${slotGuide}
  Only use an image as a logo if it is a logo by itself (not a whole slide). Photos should be real photographs without much text. Do not use the same image for two photo slots unless there is no other choice.
- rationale: two or three sentences on the choices.

The images follow in order, each preceded by its index and file name.`,
          },
          ...usable.flatMap((image, index) => [
            { text: `Image ${index}: ${image.name}` },
            { inlineData: { mimeType: image.match[1], data: image.match[2] } },
          ]),
        ],
      },
    ],
    config: { responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA, temperature: 0.2 },
  });

  const parsed = JSON.parse(response.text || "{}") as Record<string, unknown>;
  const brand = sanitizeUserBrand({
    name: parsed.name || organisationName,
    tagline: parsed.tagline,
    font: parsed.font,
    coverStyle: parsed.cover_style,
    colours: { primary: parsed.primary, accent: parsed.accent, dark: parsed.dark, neutral: parsed.neutral, light: parsed.light },
    scopeColours: [parsed.scope1, parsed.scope2, parsed.scope3],
  });
  const slots: BrandSuggestion["slots"] = {};
  for (const slot of PHOTO_SLOTS) {
    const index = Number(parsed[slot]);
    if (Number.isInteger(index) && index >= 0 && index < usable.length) slots[slot] = usable[index].index;
  }
  return { brand, slots, rationale: String(parsed.rationale || "") };
}
