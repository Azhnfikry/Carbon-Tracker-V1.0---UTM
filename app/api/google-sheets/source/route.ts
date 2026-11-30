import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { saveUserSheet, sheetInfo } from "@/lib/google-workbook";

export const runtime = "nodejs";

async function currentUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

const serviceAccountEmail = () => process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || "";

// GET   The user's saved Google Sheet link ("" = default sheet) and the address to share it with.
export async function GET() {
  const { supabase, user } = await currentUser();
  if (!user) return NextResponse.json({ error: "Please log in again." }, { status: 401 });

  const { data } = await supabase.from("user_data_sources").select("google_sheet_url, google_sheet_name").eq("user_id", user.id).maybeSingle();
  return NextResponse.json({
    url: data?.google_sheet_url || "",
    name: data?.google_sheet_name || "",
    hasDefault: Boolean(process.env.GOOGLE_SHEETS_IMPORT_FILE_ID),
    serviceAccountEmail: serviceAccountEmail(),
  });
}

// PUT { url }   Checks the sheet can be opened, then saves it. An empty url returns to the default sheet.
export async function PUT(request: Request) {
  const { supabase, user } = await currentUser();
  if (!user) return NextResponse.json({ error: "Please log in again." }, { status: 401 });

  try {
    const url = String((await request.json())?.url || "").trim();
    if (!url) {
      await saveUserSheet(supabase, user.id, "", "");
      return NextResponse.json({ url: "", name: "" });
    }
    if (!/docs\.google\.com|drive\.google\.com/.test(url) && !/^[a-zA-Z0-9-_]{20,}$/.test(url)) {
      return NextResponse.json({ error: "Paste the full Google Sheet link (https://docs.google.com/spreadsheets/d/...)." }, { status: 400 });
    }
    const { metadata } = await sheetInfo(url);
    await saveUserSheet(supabase, user.id, url, metadata.name);
    return NextResponse.json({ url, name: metadata.name });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
