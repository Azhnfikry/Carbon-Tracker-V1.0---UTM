import { NextResponse } from "next/server";
import { defaultUserBrand, IMAGE_SLOTS, sanitizeUserBrand, type ImageSlot } from "@/lib/report/brand";
import { loadUserBrand } from "@/lib/report/load";
import { errorResponse, reportRequest } from "@/lib/report/request";

export const runtime = "nodejs";

// PUT { slot, dataUri }   Saves one image of the user's report template ("" removes it).
export async function PUT(request: Request) {
  const auth = await reportRequest(request);
  if ("error" in auth) return auth.error;

  try {
    const body = await request.json();
    const slot = String(body?.slot || "") as ImageSlot;
    if (!IMAGE_SLOTS.some((item) => item.slot === slot)) throw new Error("Unknown image place.");

    const brand = (await loadUserBrand(auth.supabase, auth.user.id)) || defaultUserBrand();
    const images = { ...brand.images };
    if (body?.dataUri) images[slot] = String(body.dataUri);
    else delete images[slot];

    const updated = sanitizeUserBrand({ ...brand, images });
    const { error } = await auth.supabase
      .from("report_brands")
      .upsert({ user_id: auth.user.id, brand: updated, updated_at: new Date().toISOString() });
    if (error) throw new Error(`Could not save the image (${error.message}). Has the report_brands migration been run?`);
    return NextResponse.json({ brand: updated });
  } catch (error) {
    return errorResponse(error, 400);
  }
}
