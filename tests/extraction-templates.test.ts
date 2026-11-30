import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { convertToFactorUnit } from "@/lib/emission-calculations";
import { mergeEmissionFactorsWithLocalDefinitions } from "@/lib/emission-factor-sync";
import { extractParcMonthlyActivity } from "@/lib/extraction-templates";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SOURCES = ["Electricity (TNB)", "LPG (tenants)", "Water (Air Selangor)", "Sewerage (IWK)", "Waste - General / landfill", "Waste - Recyclables", "Waste - Green waste"];

// Monthly activity from the PARC Sustainability Data Agent workbook (approved records), Nov 2026.
const DATA: Record<string, number[][]> = {
  "2025": [...Array(11).fill([0, 0, 0, 0, 0, 0, 0]), [0, 0, 521, 179, 0, 0, 0]],
  "2026": [
    [0, 0, 563, 179, 0, 0, 0],
    [0, 0, 550, 179, 0, 0, 0],
    [0, 0, 934, 179, 0, 0, 0],
    [0, 0, 1042, 179, 11.1, 0.022493, 0],
    [54691, 0, 1199, 179, 9.06, 0.02242, 0],
    [56036, 0, 1050, 633, 9.8, 0.032355, 0],
    [52863, 0, 1351, 633, 14.461, 0.037408, 1.039],
    [55000, 0, 1139, 633, 10.92, 0.05523, 1.008],
    [50643, 0, 843, 633, 10.2441, 0.057089, 0.961],
    [48735, 0, 0, 633, 12.09, 0.057737, 0],
    [0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0],
  ],
};

function parcWorkbook() {
  const rows: unknown[][] = [
    ["Monthly activity data by source"],
    ["Quantities in each source's unit (row 7). Rebuilt automatically - do not edit."],
    [],
    ["Scope / group", null, "Scope 2", "Scope 3"],
    ["Source", null, ...SOURCES],
    ["Unit / data type", null, "kWh", "kg", "m3", "m3", "tonnes", "tonnes", "tonnes"],
  ];
  for (const [year, months] of Object.entries(DATA)) {
    months.forEach((values, m) => rows.push([m === 0 ? Number(year) : null, MONTHS[m], ...values]));
    rows.push([`Total ${year}`, null, ...SOURCES.map((_, c) => months.reduce((sum, v) => sum + v[c], 0))]);
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Monthly emissions (CO2e)"]]), "CO2e (Monthly)");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "Activity Data (Monthly)");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["data_type", "factor_kg_co2e"]]), "Emission Factors");
  return workbook;
}

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const factors = mergeEmissionFactorsWithLocalDefinitions([]);

describe("PARC Sustainability Data Agent template", () => {
  const records = extractParcMonthlyActivity(parcWorkbook())!;

  it("reads every non-zero month and skips the yearly total rows", () => {
    expect(records).toHaveLength(44);
    expect(records.filter((r) => r.Year === "2025")).toHaveLength(2);
    expect(records[0]).toEqual({
      "Activity Type": "Water Supply (m3)",
      Scope: "Scope 3",
      Quantity: "521",
      Unit: "m3",
      Year: "2025",
      Month: "12",
      Date: "2025-12-01",
    });
  });

  it("matches the yearly activity totals of the workbook", () => {
    const total = (type: string, year: string) =>
      records.filter((r) => r["Activity Type"] === type && r.Year === year).reduce((sum, r) => sum + Number(r.Quantity), 0);
    expect(total("Total Electricity Bill (kWh)", "2026")).toBe(317968);
    expect(total("Water Supply (m3)", "2026")).toBe(8671);
    expect(total("Wastewater Treatment (m3)", "2026")).toBe(4060);
    expect(total("General Waste (Landfill)", "2026")).toBeCloseTo(77.6751, 9);
    expect(total("Recyclables (Recycling)", "2026")).toBeCloseTo(0.284732, 9);
    expect(total("Green Waste (Composting)", "2026")).toBeCloseTo(3.008, 9);
  });

  it("maps every source to an emission factor in the same scope, converting tonnes to kg", () => {
    for (const record of records) {
      const scope = Number(record.Scope.slice(-1));
      const factor = factors.find((f) => f.scope === scope && normalize(f.activity_type) === normalize(record["Activity Type"]));
      expect(factor, record["Activity Type"]).toBeDefined();
      if (record.Unit === "tonnes") expect(convertToFactorUnit(Number(record.Quantity), record.Unit, factor!.unit)).toBeCloseTo(Number(record.Quantity) * 1000, 6);
    }
  });

  it("ignores workbooks that are not this template", () => {
    const other = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(other, XLSX.utils.aoa_to_sheet([["Year", "Month", "Total Electricity Bill (kWh)"]]), "Scope 2 - Electricity");
    expect(extractParcMonthlyActivity(other)).toBeNull();
    // The UTM masterlist has an "Activity Data (Monthly)" tab with a different layout.
    const utm = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(utm, XLSX.utils.aoa_to_sheet([["Scope", null, "Scope 1"], ["Source", null, "Diesel"], ["Unit", null, "litre"]]), "Activity Data (Monthly)");
    expect(extractParcMonthlyActivity(utm)).toBeNull();
  });
});
