// Brand settings for the GHG inventory report. The built-in UTM brand uses image files in
// templates/assets/; users can also save their own brand kit (UserBrand, below).

export interface BrandImages {
  cover_photo: string; // cover, right-hand photo
  gateway_photo: string; // photo band on the "About this report" page
  back_photo: string; // back cover
  logo_white: string; // cover and back cover
  logo_colour: string; // running header
  tagline: string; // footer and cover tagline
}

export interface Brand {
  id: string;
  name: string;
  images: BrandImages;
  colours: {
    maroon: string; // headings, Scope 1
    red: string; // accents, section tabs, Scope 2
    charcoal: string; // table headers
    grey: string; // rules, Scope 3
    mist: string; // box backgrounds
  };
  scopeColours: [string, string, string];
}

// Paths the template uses for each image slot (relative to templates/).
export const TEMPLATE_IMAGE_PATHS: Record<keyof BrandImages, string> = {
  cover_photo: "assets/cover_kl_tower.jpg",
  gateway_photo: "assets/kl_gateway.jpg",
  back_photo: "assets/kl_collage.jpg",
  logo_white: "assets/logo_white.png",
  logo_colour: "assets/logo_colour.png",
  tagline: "assets/tagline_maroon.png",
};

export const BRANDS: Record<string, Brand> = {
  utm: {
    id: "utm",
    name: "Universiti Teknologi Malaysia",
    images: {
      cover_photo: "cover_kl_tower.jpg",
      gateway_photo: "kl_gateway.jpg",
      back_photo: "kl_collage.jpg",
      logo_white: "logo_white.png",
      logo_colour: "logo_colour.png",
      tagline: "tagline_maroon.png",
    },
    colours: { maroon: "#7A1A2A", red: "#C1393E", charcoal: "#3E3E3E", grey: "#C9C9C9", mist: "#F3F3F3" },
    scopeColours: ["#7A1A2A", "#C1393E", "#8C8C8C"],
  },
};

export const DEFAULT_BRAND_ID = "utm";

export function getBrand(id?: string | null): Brand {
  return BRANDS[id || DEFAULT_BRAND_ID] || BRANDS[DEFAULT_BRAND_ID];
}

// ── User report templates ─────────────────────────────────────────────────────────────
// A user's own brand kit, saved in report_brands. The layout stays the tested template; the
// brand kit sets its images, colours, font, cover style and the name and tagline text.

export type ImageSlot = keyof BrandImages;

export const IMAGE_SLOTS: Array<{ slot: ImageSlot; label: string; hint: string }> = [
  { slot: "logo_colour", label: "Logo (colour)", hint: "Running header on every page. A transparent PNG works best." },
  { slot: "logo_white", label: "Logo (white)", hint: "Cover and back cover. Leave empty to show the colour logo in white." },
  { slot: "cover_photo", label: "Cover photo", hint: "Large photo on the cover." },
  { slot: "gateway_photo", label: "Section photo", hint: "Photo band on the \"About this report\" page." },
  { slot: "back_photo", label: "Back cover photo", hint: "Top of the back cover." },
  { slot: "tagline", label: "Tagline image (optional)", hint: "Footer of every page. Leave empty to use the tagline text." },
];

export const BRAND_FONTS = ["Poppins", "Inter", "Montserrat", "Lato", "Roboto", "Open Sans", "Source Sans 3", "Nunito Sans", "Merriweather Sans"];

export const COVER_STYLES: Array<{ id: string; label: string }> = [
  { id: "diagonal", label: "Diagonal panels" },
  { id: "fullbleed", label: "Full-page photo" },
  { id: "band", label: "Colour block with photo band" },
];

export interface BrandColours {
  primary: string; // headings, Scope 1
  accent: string; // section tabs, cover panel, Scope 2
  dark: string; // table headers, back cover
  neutral: string; // rules and lines
  light: string; // box backgrounds
}

export interface UserBrand {
  name: string;
  tagline: string;
  font: string;
  coverStyle: string;
  colours: BrandColours;
  scopeColours: [string, string, string];
  images: Partial<Record<ImageSlot, string>>; // base64 data URIs
}

export function defaultUserBrand(): UserBrand {
  return {
    name: "",
    tagline: "",
    font: "Poppins",
    coverStyle: "diagonal",
    colours: { primary: "#1F3A5F", accent: "#2E86AB", dark: "#333F48", neutral: "#C8CDD2", light: "#F2F4F6" },
    scopeColours: ["#1F3A5F", "#2E86AB", "#9AA5B1"],
    images: {},
  };
}

// Printed size (mm) of each image place in the template. Photos fill their box (CSS
// background-size: cover); logos and the tagline are fitted to a fixed height.
function printBox(slot: ImageSlot, coverStyle: string): { width: number; height: number; fit: "cover" | "height" } {
  switch (slot) {
    case "cover_photo":
      if (coverStyle === "fullbleed") return { width: 210, height: 297, fit: "cover" };
      if (coverStyle === "band") return { width: 210, height: 119, fit: "cover" };
      return { width: 130, height: 297, fit: "cover" };
    case "gateway_photo":
      return { width: 210, height: 58, fit: "cover" };
    case "back_photo":
      return { width: 210, height: 178, fit: "cover" };
    case "logo_white":
      return { width: 0, height: 15, fit: "height" };
    case "logo_colour":
      return { width: 0, height: 7, fit: "height" };
    case "tagline":
      return { width: 0, height: 4, fit: "height" };
  }
}

// Print resolution (dots per inch) an image of the given pixel size gets in its place.
export function printDpi(slot: ImageSlot, coverStyle: string, widthPx: number, heightPx: number) {
  const box = printBox(slot, coverStyle);
  // Filling a box scales the image until both sides cover it, so the larger scale applies.
  const mmPerPixel = box.fit === "height" ? box.height / heightPx : Math.max(box.width / widthPx, box.height / heightPx);
  return Math.round(25.4 / mmPerPixel);
}

// Below this an image looks soft when the PDF is printed or zoomed.
export const MIN_PRINT_DPI = 120;

const HEX = /^#[0-9a-f]{6}$/i;
const IMAGE_URI = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
export const MAX_IMAGE_URI_LENGTH = 3_000_000; // about 2.2 MB per image

const colour = (value: unknown, fallback: string) => (typeof value === "string" && HEX.test(value.trim()) ? value.trim().toUpperCase() : fallback);
const text = (value: unknown, max: number) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Cleans a brand kit from the browser or the AI: unknown fonts, styles and invalid colours fall
// back to defaults; images must be PNG, JPEG or WebP data URIs within the size limit.
export function sanitizeUserBrand(input: unknown): UserBrand {
  const raw = (input && typeof input === "object" ? input : {}) as Partial<UserBrand> & Record<string, unknown>;
  const defaults = defaultUserBrand();
  const rawColours = (raw.colours || {}) as Partial<BrandColours>;
  const rawScopes = Array.isArray(raw.scopeColours) ? raw.scopeColours : [];
  const images: UserBrand["images"] = {};
  for (const { slot } of IMAGE_SLOTS) {
    const value = (raw.images as Record<string, unknown> | undefined)?.[slot];
    if (!value) continue;
    if (typeof value !== "string" || !IMAGE_URI.test(value)) throw new Error(`The ${slot.replace(/_/g, " ")} must be a PNG, JPEG or WebP image.`);
    if (value.length > MAX_IMAGE_URI_LENGTH) throw new Error(`The ${slot.replace(/_/g, " ")} is too large. Use an image under 2 MB.`);
    images[slot] = value;
  }
  return {
    name: text(raw.name, 120),
    tagline: text(raw.tagline, 80),
    font: BRAND_FONTS.includes(String(raw.font)) ? String(raw.font) : defaults.font,
    coverStyle: COVER_STYLES.some((style) => style.id === raw.coverStyle) ? String(raw.coverStyle) : defaults.coverStyle,
    colours: {
      primary: colour(rawColours.primary, defaults.colours.primary),
      accent: colour(rawColours.accent, defaults.colours.accent),
      dark: colour(rawColours.dark, defaults.colours.dark),
      neutral: colour(rawColours.neutral, defaults.colours.neutral),
      light: colour(rawColours.light, defaults.colours.light),
    },
    scopeColours: [0, 1, 2].map((i) => colour(rawScopes[i], defaults.scopeColours[i])) as [string, string, string],
    images,
  };
}
