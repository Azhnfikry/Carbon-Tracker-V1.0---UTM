import type { SupabaseClient } from "@supabase/supabase-js";
import { extractGoogleFileId, getGoogleAccessToken, GOOGLE_SCOPES } from "@/lib/google-auth";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const GOOGLE_SHEET_MIME = "application/vnd.google-apps.spreadsheet";

async function driveFetch(path: string, accessToken: string) {
  const separator = path.includes("?") ? "&" : "?";
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${path}${separator}supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 404) {
      throw new Error(
        `Google Sheet not found. Share it with ${process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL} (Viewer access) and try again.`
      );
    }
    throw new Error(data.error?.message || "Google Drive request failed.");
  }

  return response;
}

export const WORKBOOK_MIME = XLSX_MIME;

const DATA_SOURCES_TABLE = "user_data_sources";

// The user's own Google Sheet link, or "" when they use the default sheet. A missing table
// (migration not run yet) also falls back to the default.
export async function userSheetUrl(supabase: SupabaseClient, userId: string) {
  const { data, error } = await supabase.from(DATA_SOURCES_TABLE).select("google_sheet_url").eq("user_id", userId).maybeSingle();
  return error ? "" : String(data?.google_sheet_url || "");
}

export async function saveUserSheet(supabase: SupabaseClient, userId: string, url: string, name: string) {
  const { error } = url
    ? await supabase
        .from(DATA_SOURCES_TABLE)
        .upsert({ user_id: userId, google_sheet_url: url, google_sheet_name: name, updated_at: new Date().toISOString() })
    : await supabase.from(DATA_SOURCES_TABLE).delete().eq("user_id", userId);
  if (error) {
    throw new Error(`Could not save the Google Sheet link (${error.message}). Has the user_data_sources migration been run?`);
  }
}

// Name and type of a sheet, which also confirms the service account can open it.
export async function sheetInfo(sheetUrl: string) {
  const fileId = extractGoogleFileId(sheetUrl);
  if (!fileId) throw new Error("Enter a Google Sheet link.");
  const accessToken = await getGoogleAccessToken([GOOGLE_SCOPES.driveReadonly]);
  const metadata = await (await driveFetch(`${fileId}?fields=name,mimeType,modifiedTime`, accessToken)).json();
  return { fileId, accessToken, metadata: metadata as { name: string; mimeType: string; modifiedTime?: string } };
}

// Downloads a data collection workbook as .xlsx: the given sheet link, or the default
// sheet (GOOGLE_SHEETS_IMPORT_FILE_ID) when none is given.
export async function downloadSharedWorkbook(sheetUrl?: string) {
  const source = sheetUrl || process.env.GOOGLE_SHEETS_IMPORT_FILE_ID;
  if (!extractGoogleFileId(source)) {
    throw new Error("No Google Sheet link saved. Add your data collection sheet link on Bulk Upload.");
  }
  const { fileId, accessToken, metadata } = await sheetInfo(source!);

  // Native Google Sheets must be exported; uploaded Excel files are downloaded as-is.
  const download =
    metadata.mimeType === GOOGLE_SHEET_MIME
      ? await driveFetch(`${fileId}/export?mimeType=${encodeURIComponent(XLSX_MIME)}`, accessToken)
      : await driveFetch(`${fileId}?alt=media`, accessToken);

  return {
    fileId,
    name: /\.xlsx?$/i.test(metadata.name) ? metadata.name : `${metadata.name}.xlsx`,
    modifiedTime: (metadata.modifiedTime as string) || "",
    buffer: await download.arrayBuffer(),
  };
}
