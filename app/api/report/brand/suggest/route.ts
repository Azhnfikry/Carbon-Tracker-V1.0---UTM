import { NextResponse } from "next/server";
import { suggestBrand, type BrandSourceImage } from "@/lib/report/brand-ai";
import { errorResponse, reportRequest } from "@/lib/report/request";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_IMAGES = 16;

// POST { images: [{ name, dataUri }], notes, organisationName }   AI suggestions for the
// report template from the user's brand material. Nothing is saved.
export async function POST(request: Request) {
  const auth = await reportRequest(request);
  if ("error" in auth) return auth.error;

  try {
    const body = await request.json();
    const images = (Array.isArray(body?.images) ? body.images : []).slice(0, MAX_IMAGES).map((image: BrandSourceImage) => ({
      name: String(image?.name || "image").slice(0, 120),
      dataUri: String(image?.dataUri || ""),
    }));
    const suggestion = await suggestBrand(images, String(body?.notes || "").slice(0, 1000), String(body?.organisationName || "").slice(0, 120));
    return NextResponse.json(suggestion);
  } catch (error) {
    console.error("Report template suggestion error:", error);
    return errorResponse(error);
  }
}
