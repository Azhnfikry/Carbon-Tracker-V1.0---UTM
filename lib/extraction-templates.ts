import * as XLSX from "xlsx";

// Known workbook templates with a fixed layout. Each is read directly instead of by the
// generic sheet scanner in /api/extract-emissions, which would also pick up totals and
// factor tables from these workbooks.

export interface TemplateEmission {
  "Activity Type": string;
  Scope: string;
  Quantity: string;
  Unit: string;
  Year: string;
  Month: string;
  Date: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

// PARC Sustainability Data Agent sources -> emission factor activity type (lib/emission-factors.ts).
// Order matters: sewerage is checked before water.
const PARC_SOURCES: Array<{ pattern: RegExp; activityType: string; scope: string }> = [
  { pattern: /electric/i, activityType: "Total Electricity Bill (kWh)", scope: "Scope 2" },
  { pattern: /\blpg\b/i, activityType: "LPG - Tenants (kg)", scope: "Scope 3" },
  { pattern: /sewer|wastewater|\biwk\b/i, activityType: "Wastewater Treatment (m3)", scope: "Scope 3" },
  { pattern: /water/i, activityType: "Water Supply (m3)", scope: "Scope 3" },
  { pattern: /recycl/i, activityType: "Recyclables (Recycling)", scope: "Scope 3" },
  { pattern: /green|garden|landscape/i, activityType: "Green Waste (Composting)", scope: "Scope 3" },
  { pattern: /general|landfill/i, activityType: "General Waste (Landfill)", scope: "Scope 3" },
];

const label = (value: unknown) => String(value ?? "").trim().toLowerCase();

// Reads the "Activity Data (Monthly)" tab of the PARC Sustainability Data Agent workbook:
// label rows "Scope / group", "Source" and "Unit / data type", then one row per month
// (year in the first column of each block) and a "Total <year>" row, which is skipped.
// Returns null when the workbook is not this template.
export function extractParcMonthlyActivity(workbook: XLSX.WorkBook): TemplateEmission[] | null {
  const sheet = workbook.Sheets["Activity Data (Monthly)"];
  if (!sheet) return null;

  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, blankrows: true });
  const find = (text: string) => rows.findIndex((row) => label(row[0]) === text);
  const scopeRow = find("scope / group");
  const sourceRow = find("source");
  const unitRow = find("unit / data type");
  if (scopeRow < 0 || sourceRow < 0 || unitRow < 0) return null;

  // Scope labels are written once over each group of source columns.
  const columns: Array<{ index: number; source: string; unit: string; scope: string }> = [];
  let scope = "";
  for (let c = 2; c < rows[sourceRow].length; c++) {
    if (label(rows[scopeRow][c])) scope = String(rows[scopeRow][c]).trim();
    const source = String(rows[sourceRow][c] ?? "").trim();
    if (source) columns.push({ index: c, source, unit: String(rows[unitRow][c] ?? "").trim(), scope });
  }

  const emissions: TemplateEmission[] = [];
  let year: number | null = null;
  for (const row of rows.slice(Math.max(scopeRow, sourceRow, unitRow) + 1)) {
    if (typeof row[0] === "number") year = row[0];
    if (/^total/i.test(String(row[0] ?? ""))) continue;
    const month = MONTHS.indexOf(label(row[1]));
    if (!year || month < 0) continue;

    for (const column of columns) {
      const value = row[column.index];
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
      const mapped = PARC_SOURCES.find((entry) => entry.pattern.test(column.source));
      const mm = String(month + 1).padStart(2, "0");
      emissions.push({
        "Activity Type": mapped?.activityType || column.source,
        Scope: mapped?.scope || column.scope || "Scope 3",
        Quantity: String(value),
        Unit: column.unit,
        Year: String(year),
        Month: mm,
        Date: `${year}-${mm}-01`,
      });
    }
  }
  return emissions;
}
