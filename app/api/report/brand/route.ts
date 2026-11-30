import { NextResponse } from "next/server";
import { sanitizeUserBrand } from "@/lib/report/brand";
import { loadUserBrand } from "@/lib/report/load";
import { errorResponse, reportRequest } from "@/lib/report/request";

export const runtime = "nodejs";

const MIGRATION_HINT = "Has the report_brands migration been run?";

// GET   The user's report template (null = built-in UTM template) and organisation name.
export async function GET(request: Request) {
  const auth = await reportRequest(request);
  if ("error" in auth) return auth.error;

  const [brand, company] = await Promise.all([
    loadUserBrand(auth.supabase, auth.user.id),
    auth.supabase.from("company_info").select("company_name").eq("user_id", auth.user.id).maybeSingle(),
  ]);
  return NextResponse.json({ brand, organisationName: String(company.data?.company_name || "") });
}

// PUT { brand }   Saves the template settings. Images already saved are kept; each image is
// saved on its own through /api/report/brand/image, because together they can exceed the
// request size limit.
export async function PUT(request: Request) {
  const auth = await reportRequest(request);
  if ("error" in auth) return auth.error;

  try {
    const existing = await loadUserBrand(auth.supabase, auth.user.id);
    const brand = sanitizeUserBrand({ ...(await request.json())?.brand, images: existing?.images || {} });
    const { error } = await auth.supabase
      .from("report_brands")
      .upsert({ user_id: auth.user.id, brand, updated_at: new Date().toISOString() });
    if (error) throw new Error(`Could not save the report template (${error.message}). ${MIGRATION_HINT}`);
    return NextResponse.json({ brand });
  } catch (error) {
    return errorResponse(error, 400);
  }
}

// DELETE   Removes the user's template, returning to the built-in one.
export async function DELETE(request: Request) {
  const auth = await reportRequest(request);
  if ("error" in auth) return auth.error;

  const { error } = await auth.supabase.from("report_brands").delete().eq("user_id", auth.user.id);
  if (error) return errorResponse(new Error(`Could not reset the report template (${error.message}). ${MIGRATION_HINT}`));
  return NextResponse.json({ brand: null });
}
