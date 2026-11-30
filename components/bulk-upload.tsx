"use client";

import type React from "react";
import { useEffect, useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Upload, FileText, Loader2, CheckCircle, XCircle, Users, RefreshCw, Link2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { calculateCombinedFactorEmissions, calculateGasEmissionsByFactors, convertToFactorUnit } from "@/lib/emission-calculations";
import { mergeEmissionFactorsWithLocalDefinitions } from "@/lib/emission-factor-sync";
import { buildFacilityOptions, type FacilityOption } from "@/lib/facilities";
import type { User } from "@supabase/supabase-js";

interface ExtractedEmissionData {
	"Activity Type": string;
	Scope: string;
	Quantity: string;
	Unit: string;
	Date?: string;
	Year?: string;
	Month?: string;
	Facility?: string;
}

interface ExtractedStudentData {
	Date: string;
	Year: string;
	Month: string;
	Students: number;
	Description: string;
}

// Description prefix that marks emission rows created by a Google Sheet sync, so a re-sync can replace them.
const SHEET_SYNC_PREFIX = "Google Sheet sync";

interface BulkUploadProps {
	user: User | null;
	onUploadSuccess?: () => void;
}

export function BulkUpload({ user, onUploadSuccess }: BulkUploadProps) {
	const [uploadType, setUploadType] = useState<"emissions" | "people">("emissions");
	const [isUploading, setIsUploading] = useState(false);
	const [error, setError] = useState("");
	const [success, setSuccess] = useState("");
	const [fileName, setFileName] = useState("");
	const [extractedData, setExtractedData] = useState<ExtractedEmissionData[]>([]);
	const [extractedStudentData, setExtractedStudentData] = useState<ExtractedStudentData[]>([]);
	const [facility, setFacility] = useState("Facility 1");
	const [facilityOptions, setFacilityOptions] = useState<FacilityOption[]>([{ value: "Facility 1", label: "Facility 1" }]);
	const [isProcessing, setIsProcessing] = useState(false);
	const [processingStatus, setProcessingStatus] = useState("");
	const [isSyncing, setIsSyncing] = useState(false);
	const [syncFileId, setSyncFileId] = useState<string | null>(null);
	const [sheetSource, setSheetSource] = useState({ url: "", name: "", hasDefault: true, serviceAccountEmail: "" });
	const [sheetLinkInput, setSheetLinkInput] = useState("");
	const [isSavingSheet, setIsSavingSheet] = useState(false);
	const fileInputRef = useRef<HTMLInputElement>(null);

	const supabase = createClient();

	// The user's own sync sheet; without one, sync uses the default sheet.
	useEffect(() => {
		if (!user) return;
		fetch("/api/google-sheets/source", { credentials: "include" })
			.then((response) => (response.ok ? response.json() : null))
			.then((data) => {
				if (!data) return;
				setSheetSource(data);
				setSheetLinkInput(data.url);
			})
			.catch((error) => console.error("Error loading Google Sheet link:", error));
	}, [user]);

	const saveSheetLink = async (url: string) => {
		setIsSavingSheet(true);
		setError("");
		setSuccess("");
		try {
			const response = await fetch("/api/google-sheets/source", {
				method: "PUT",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ url: url.trim() }),
			});
			const data = await response.json();
			if (!response.ok) throw new Error(data.error || "Failed to save the Google Sheet link");
			setSheetSource((current) => ({ ...current, url: data.url, name: data.name }));
			setSheetLinkInput(data.url);
			setSuccess(data.url ? `Google Sheet "${data.name}" saved. Sync will now use this sheet.` : "Google Sheet link removed.");
		} catch (error) {
			setError(error instanceof Error ? error.message : "Failed to save the Google Sheet link");
		} finally {
			setIsSavingSheet(false);
		}
	};

	useEffect(() => {
		const loadFacilityOptions = async () => {
			if (!user) return;

			try {
				const { data, error } = await supabase
					.from("company_info")
					.select("facility_count, facility_address_line_1, facility_postcode, facility_state, facility_2_address_line_1, facility_2_postcode, facility_2_state")
					.eq("user_id", user.id)
					.single();

				if (error && error.code !== "PGRST116") throw error;
				const options = buildFacilityOptions(data);
				setFacilityOptions(options);
				setFacility((current) => (options.some((option) => option.value === current) ? current : options[0].value));
			} catch (error) {
				console.error("Error loading facility options:", error);
			}
		};

		loadFacilityOptions();
	}, [user]);

	const normalizeValue = (value: string) =>
		value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

	const parseNumber = (value: unknown) => {
		if (typeof value === "number") return value;
		const parsed = Number(String(value ?? "").replace(/,/g, "").trim());
		return Number.isFinite(parsed) ? parsed : 0;
	};

	const parsePeopleMonth = (year: string, month: string) => {
		const monthMap: Record<string, string> = {
			january: "01",
			jan: "01",
			february: "02",
			feb: "02",
			march: "03",
			mar: "03",
			april: "04",
			apr: "04",
			may: "05",
			june: "06",
			jun: "06",
			july: "07",
			jul: "07",
			august: "08",
			aug: "08",
			september: "09",
			sep: "09",
			october: "10",
			oct: "10",
			november: "11",
			nov: "11",
			december: "12",
			dec: "12",
		};
		const monthNumber = monthMap[month.toLowerCase().trim()];
		if (!/^\d{4}$/.test(year) || !monthNumber) return null;
		return `${year}-${monthNumber}-01`;
	};

	const extractPeopleTemplateFromFile = async (file: File): Promise<ExtractedStudentData[]> => {
		const XLSX = await import("xlsx");
		const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
		const isPeopleHeader = (row: (string | number)[]) => {
			const normalized = row.map((cell) => normalizeValue(String(cell)));
			return normalized.includes("year") && normalized.includes("month") && normalized.includes("student");
		};

		// The people table is either its own file or the "People" tab of the full data collection workbook.
		let rows: (string | number)[][] = [];
		let headerRowIndex = -1;
		for (const sheetName of workbook.SheetNames) {
			rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets[sheetName], {
				header: 1,
				defval: "",
				raw: false,
			});
			headerRowIndex = rows.findIndex(isPeopleHeader);
			if (headerRowIndex !== -1) break;
		}

		if (headerRowIndex === -1) {
			throw new Error("Could not find Year, Month, and Student columns in this people template.");
		}

		const headers = rows[headerRowIndex].map((cell) => normalizeValue(String(cell)));
		const yearIndex = headers.indexOf("year");
		const monthIndex = headers.indexOf("month");
		const studentIndex = headers.indexOf("student");
		let activeYear = "";

		return rows
			.slice(headerRowIndex + 1)
			.map((row) => {
				const yearValue = String(row[yearIndex] || "").trim();
				if (/^\d{4}$/.test(yearValue)) activeYear = yearValue;

				const month = String(row[monthIndex] || "").trim();
				const date = parsePeopleMonth(activeYear, month);
				const students = Math.round(parseNumber(row[studentIndex]));

				if (!date || students <= 0) return null;

				return {
					Date: date,
					Year: activeYear,
					Month: month,
					Students: students,
					Description: `People template upload from ${file.name}`,
				};
			})
			.filter((row): row is ExtractedStudentData => Boolean(row));
	};

	const parseScopeNumber = (scopeValue: string): 1 | 2 | 3 => {
		const scopeStr = scopeValue?.toString().toLowerCase().trim() || "";
		if (scopeStr.includes("scope")) {
			const match = scopeStr.match(/\d+/);
			if (match) {
				const parsed = parseInt(match[0], 10);
				if (parsed === 1 || parsed === 2 || parsed === 3) return parsed;
			}
		}

		const directValue = parseInt(scopeValue, 10);
		if (directValue === 1 || directValue === 2 || directValue === 3) return directValue;
		return 2;
	};

	const normalizeUploadDate = (
		rawDate?: string,
		rawYear?: string,
		rawMonth?: string,
		rawActivityType?: string
	): string => {
		const buildFromYearMonth = (yearValue?: string, monthValue?: string) => {
			const year = yearValue?.trim();
			const month = monthValue?.trim();
			if (!year) return null;

			if (!month) {
				return /^\d{4}$/.test(year) ? `${year}-01-01` : null;
			}

			const monthMap: Record<string, string> = {
				"1": "01",
				"01": "01",
				jan: "01",
				january: "01",
				"2": "02",
				"02": "02",
				feb: "02",
				february: "02",
				"3": "03",
				"03": "03",
				mar: "03",
				march: "03",
				"4": "04",
				"04": "04",
				apr: "04",
				april: "04",
				"5": "05",
				"05": "05",
				may: "05",
				"6": "06",
				"06": "06",
				jun: "06",
				june: "06",
				"7": "07",
				"07": "07",
				jul: "07",
				july: "07",
				"8": "08",
				"08": "08",
				aug: "08",
				august: "08",
				"9": "09",
				"09": "09",
				sep: "09",
				sept: "09",
				september: "09",
				"10": "10",
				oct: "10",
				october: "10",
				"11": "11",
				nov: "11",
				november: "11",
				"12": "12",
				dec: "12",
				december: "12",
			};

			const monthNumber = monthMap[month.toLowerCase()];
			return /^\d{4}$/.test(year) && monthNumber ? `${year}-${monthNumber}-01` : null;
		};

		const extractDateFromActivityType = (activityType?: string) => {
			if (!activityType) return null;

			const dateInBracketsMatch = activityType.match(/\((\d{4})\s*\/\s*([A-Za-z0-9]+)\)\s*$/);
			if (dateInBracketsMatch) {
				return buildFromYearMonth(dateInBracketsMatch[1], dateInBracketsMatch[2]);
			}

			const yearOnlyMatch = activityType.match(/\((\d{4})\)\s*$/);
			if (yearOnlyMatch) {
				return buildFromYearMonth(yearOnlyMatch[1], undefined);
			}

			return null;
		};

		const parsedYearMonth = buildFromYearMonth(rawYear, rawMonth);
		if ((!rawDate || rawDate === "-") && parsedYearMonth) {
			return parsedYearMonth;
		}

		const parsedFromActivityType = extractDateFromActivityType(rawActivityType);
		if ((!rawDate || rawDate === "-") && parsedFromActivityType) {
			return parsedFromActivityType;
		}

		if (!rawDate || rawDate === "-") {
			return new Date().toISOString().split("T")[0];
		}

		const trimmed = rawDate.trim();
		const directDate = new Date(trimmed);
		if (!Number.isNaN(directDate.getTime())) {
			return directDate.toISOString().split("T")[0];
		}

		const monthMatch = trimmed.match(/^(\d{4})\s*\/\s*([A-Za-z]+)$/);
		if (monthMatch) {
			const [, year, monthName] = monthMatch;
			const parsed = new Date(`${monthName} 1, ${year}`);
			if (!Number.isNaN(parsed.getTime())) {
				return parsed.toISOString().split("T")[0];
			}
		}

		const yearMatch = trimmed.match(/^(\d{4})$/);
		if (yearMatch) {
			return `${yearMatch[1]}-01-01`;
		}

		return parsedYearMonth || parsedFromActivityType || new Date().toISOString().split("T")[0];
	};

	const findMatchingFactor = (activityType: string, scopeNumber: 1 | 2 | 3, factors: any[]) => {
		const normalizedActivity = normalizeValue(activityType);
		const scopedFactors = factors.filter((factor) => factor.scope === scopeNumber);

		return (
			scopedFactors.find((factor) => normalizeValue(factor.activity_type) === normalizedActivity) ||
			scopedFactors.find((factor) => normalizedActivity.includes(normalizeValue(factor.activity_type))) ||
			scopedFactors.find((factor) => normalizeValue(factor.activity_type).includes(normalizedActivity)) ||
			scopedFactors.find((factor) => {
				const factorActivity = normalizeValue(factor.activity_type);
				return normalizedActivity
					.split(" ")
					.filter((part) => part.length > 2)
					.some((part) => factorActivity.includes(part));
			})
		);
	};

	const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		if (!file) return;

		// Validate file type
		const allowedTypes = [
			"text/csv",
			"application/csv",
			"application/pdf",
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			"application/vnd.ms-excel",
		];

		const extension = file.name.toLowerCase().split(".").pop() || "";
		const allowedExtensions = uploadType === "people" ? ["xlsx", "xls"] : ["csv", "pdf", "docx", "xlsx", "xls"];

		const isAllowedFile = uploadType === "people"
			? allowedExtensions.includes(extension)
			: allowedTypes.includes(file.type) || allowedExtensions.includes(extension);

		if (!isAllowedFile) {
			setError(uploadType === "people" ? "Please upload the people template as an Excel file" : "Please upload a CSV, PDF, DOCX, or Excel file");
			return;
		}

		setFileName(file.name);
		setError("");
		setSuccess("");
		setExtractedData([]);
		setExtractedStudentData([]);
		setSyncFileId(null);

		if (uploadType === "people") {
			await extractPeopleDataFromFile(file);
			return;
		}

		await extractDataFromFile(file);
	};

	const extractPeopleDataFromFile = async (file: File) => {
		setIsUploading(true);
		setError("");

		try {
			const extracted = await extractPeopleTemplateFromFile(file);

			if (extracted.length === 0) {
				setError("No student data found in the people template");
				return;
			}

			setExtractedStudentData(extracted);
			setSuccess(`Successfully extracted ${extracted.length} monthly student records`);
		} catch (error) {
			setError(error instanceof Error ? error.message : "Failed to process people template");
		} finally {
			setIsUploading(false);
		}
	};

	const requestEmissionExtraction = async (file: File): Promise<ExtractedEmissionData[]> => {
		const formData = new FormData();
		formData.append("file", file);

		const response = await fetch("/api/extract-emissions", {
			method: "POST",
			body: formData,
		});

		const data = await response.json();

		if (!response.ok) {
			const errorMsg = data.error || "Failed to extract emissions from file";
			const hint = data.hint ? ` ${data.hint}` : "";
			throw new Error(errorMsg + hint);
		}

		return data.emissions || [];
	};

	const extractDataFromFile = async (file: File) => {
		setIsUploading(true);
		setError("");

		try {
			const extracted = await requestEmissionExtraction(file);

			if (extracted.length === 0) {
				setError("No emission data found in the file");
				return;
			}

			setExtractedData(extracted);
			setSuccess(`Successfully extracted ${extracted.length} emission entries`);
		} catch (error) {
			setError(error instanceof Error ? error.message : "Failed to process file");
		} finally {
			setIsUploading(false);
		}
	};

	const clearPreview = () => {
		setExtractedData([]);
		setExtractedStudentData([]);
		setFileName("");
		setSyncFileId(null);
		if (fileInputRef.current) fileInputRef.current.value = "";
	};

	// Matches extracted rows to emission factors and inserts them in batches of 100.
	const insertEmissions = async (items: ExtractedEmissionData[], description: string) => {
		if (!user) throw new Error("Please login to save entries");

		const { data: factors, error: factorError } = await supabase
			.from("emission_factors")
			.select("*");

		if (factorError) throw factorError;

		const factorList = mergeEmissionFactorsWithLocalDefinitions(factors || []);

		const entriesToInsert = items.map((item) => {
			const scopeNumber = parseScopeNumber(item.Scope);
			const matchedFactor = findMatchingFactor(item["Activity Type"], scopeNumber, factorList);

			// Waste is reported in tonnes or kg depending on the column; store it in the factor's unit.
			const quantity = convertToFactorUnit(parseFloat(item.Quantity), item.Unit, matchedFactor?.unit);
			const factor = matchedFactor?.factor || 1;

			// Calculate individual gas emissions using available factors or fallback ratios
			const co2Factor = matchedFactor?.co2 ?? null;
			const ch4Factor = matchedFactor?.ch4 ?? null;
			const n2oFactor = matchedFactor?.n2o ?? null;
			const { co2, ch4, n2o, co2e } =
				co2Factor !== null || ch4Factor !== null || n2oFactor !== null
					? calculateGasEmissionsByFactors(
							quantity,
							typeof co2Factor === "number" ? co2Factor : 0,
							typeof ch4Factor === "number" ? ch4Factor : 0,
							typeof n2oFactor === "number" ? n2oFactor : 0
						)
					: calculateCombinedFactorEmissions(quantity, factor);

			return {
				user_id: user.id,
				activity_type: matchedFactor?.activity_type || item["Activity Type"],
				category: matchedFactor?.category || "Unknown",
				facility: item.Facility || facility,
				scope: scopeNumber,
				quantity,
				unit: matchedFactor?.unit || item.Unit,
				emission_factor: factor,
				co2_equivalent: co2e,
				co2,
				ch4,
				n2o,
				date: normalizeUploadDate(item.Date, item.Year, item.Month, item["Activity Type"]),
				description,
			};
		});

		const batchSize = 100;
		let successCount = 0;

		for (let i = 0; i < entriesToInsert.length; i += batchSize) {
			const batch = entriesToInsert.slice(i, i + batchSize);
			const { error: insertError } = await supabase
				.from("emissions")
				.insert(batch);

			if (insertError) {
				throw new Error(`Batch ${Math.floor(i / batchSize) + 1}: ${insertError.message}`);
			}
			successCount += batch.length;
			setProcessingStatus(`Inserted ${successCount} of ${entriesToInsert.length} entries...`);
		}

		return successCount;
	};

	// Upserts monthly student counts; an existing month is overwritten rather than duplicated.
	const saveStudentCounts = async (items: ExtractedStudentData[]) => {
		if (!user) throw new Error("Please login to save student records");

		const rowsToUpsert = items.map((item) => ({
			user_id: user.id,
			date: item.Date,
			students: item.Students,
			description: item.Description,
		}));

		const batchSize = 100;
		let successCount = 0;

		for (let i = 0; i < rowsToUpsert.length; i += batchSize) {
			const batch = rowsToUpsert.slice(i, i + batchSize);
			const { error: insertError } = await supabase
				.from("student_counts")
				.upsert(batch, { onConflict: "user_id,date" });

			if (insertError) {
				throw new Error(`Batch ${Math.floor(i / batchSize) + 1}: ${insertError.message}`);
			}

			successCount += batch.length;
			setProcessingStatus(`Saved ${successCount} of ${rowsToUpsert.length} student records...`);
		}

		return successCount;
	};

	const handleBulkInsert = async () => {
		if (!user) {
			setError("Please login to save entries");
			return;
		}

		if (extractedData.length === 0) {
			setError("No data to insert");
			return;
		}

		setIsProcessing(true);
		setProcessingStatus("Processing entries...");

		try {
			const successCount = await insertEmissions(extractedData, `Bulk uploaded from ${fileName}`);
			setSuccess(`✅ Successfully inserted ${successCount} emission entries!`);
			clearPreview();
			onUploadSuccess?.();
		} catch (error) {
			console.error("Database insertion error:", error);
			setError(error instanceof Error ? error.message : "Failed to insert entries");
		} finally {
			setIsProcessing(false);
			setProcessingStatus("");
		}
	};

	const handleStudentBulkInsert = async () => {
		if (!user) {
			setError("Please login to save student records");
			return;
		}

		if (extractedStudentData.length === 0) {
			setError("No student data to insert");
			return;
		}

		setIsProcessing(true);
		setProcessingStatus("Processing student records...");

		try {
			const successCount = await saveStudentCounts(extractedStudentData);
			setSuccess(`Successfully saved ${successCount} student records!`);
			clearPreview();
			onUploadSuccess?.();
		} catch (error) {
			console.error("Student count insertion error:", error);
			setError(error instanceof Error ? error.message : "Failed to insert student records");
		} finally {
			setIsProcessing(false);
			setProcessingStatus("");
		}
	};

	// Downloads the shared data collection workbook and extracts emissions and student numbers for preview.
	const handleSheetSync = async () => {
		clearPreview();
		setError("");
		setSuccess("");
		setIsSyncing(true);

		try {
			const response = await fetch("/api/google-sheets/import", { credentials: "include" });
			if (!response.ok) {
				const data = await response.json().catch(() => ({}));
				throw new Error(data.error || "Failed to download the Google Sheet");
			}

			const name = decodeURIComponent(response.headers.get("X-File-Name") || "Google Sheet.xlsx");
			const file = new File([await response.blob()], name, {
				type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			});

			const [emissions, people] = await Promise.all([
				requestEmissionExtraction(file),
				extractPeopleTemplateFromFile(file).catch(() => [] as ExtractedStudentData[]),
			]);

			if (emissions.length === 0 && people.length === 0) {
				throw new Error(`No filled-in data found in "${name}"`);
			}

			setExtractedData(emissions);
			setExtractedStudentData(people);
			setFileName(name);
			setSyncFileId(response.headers.get("X-File-Id"));
			setSuccess(
				`Found ${emissions.length} emission entries and ${people.length} monthly student records in "${name}". Review the preview, then save.`
			);
		} catch (error) {
			setError(error instanceof Error ? error.message : "Failed to sync from Google Sheet");
		} finally {
			setIsSyncing(false);
		}
	};

	// Saves a sheet sync. New rows are inserted first; rows from earlier syncs of the same
	// sheet are removed only after that succeeds, so a failed sync never loses data.
	const handleSyncSave = async () => {
		if (!user || !syncFileId) return;

		const description = `${SHEET_SYNC_PREFIX} ${new Date().toISOString()} [${syncFileId}]`;
		setIsProcessing(true);
		setError("");
		setSuccess("");

		try {
			let emissionCount = 0;

			if (extractedData.length > 0) {
				try {
					emissionCount = await insertEmissions(extractedData, description);
				} catch (insertError) {
					await supabase.from("emissions").delete().eq("user_id", user.id).eq("description", description);
					throw insertError;
				}

				setProcessingStatus("Removing entries from the previous sync...");
				const { error: deleteError } = await supabase
					.from("emissions")
					.delete()
					.eq("user_id", user.id)
					.like("description", `${SHEET_SYNC_PREFIX} % [${syncFileId}]`)
					.neq("description", description);

				if (deleteError) {
					throw new Error(`New entries were saved, but entries from the previous sync could not be removed: ${deleteError.message}`);
				}
			}

			const studentCount = extractedStudentData.length > 0 ? await saveStudentCounts(extractedStudentData) : 0;

			setSuccess(`Synced ${emissionCount} emission entries and ${studentCount} student records from "${fileName}".`);
			clearPreview();
			onUploadSuccess?.();
		} catch (error) {
			console.error("Google Sheet sync save error:", error);
			setError(error instanceof Error ? error.message : "Failed to save synced data");
		} finally {
			setIsProcessing(false);
			setProcessingStatus("");
		}
	};

	return (
		<div className="space-y-6">
			<Card>
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						<Upload className="h-5 w-5" />
						Bulk Upload Emissions
					</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4">
					<div className="space-y-3 rounded-lg border p-4">
						<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
							<div className="space-y-1">
								<p className="text-sm font-medium">Shared Google Sheet</p>
								<p className="text-xs text-muted-foreground">
									Pull the latest entries from the data collection sheet that data owners fill in. Emission data and student
									numbers are previewed before saving, and saving replaces the previous sync.
								</p>
							</div>
							<Button
								type="button"
								variant="outline"
								onClick={handleSheetSync}
								disabled={isSyncing || isUploading || isProcessing || isSavingSheet || (!sheetSource.url && !sheetSource.hasDefault)}
								className="shrink-0"
							>
								{isSyncing ? (
									<>
										<Loader2 className="h-4 w-4 animate-spin mr-2" />
										Syncing...
									</>
								) : (
									<>
										<RefreshCw className="h-4 w-4 mr-2" />
										Sync from Google Sheet
									</>
								)}
							</Button>
						</div>

						<div className="space-y-2">
							<Label htmlFor="sheet-link" className="text-xs">
								Google Sheet link
							</Label>
							<div className="flex flex-col gap-2 sm:flex-row">
								<Input
									id="sheet-link"
									value={sheetLinkInput}
									onChange={(event) => setSheetLinkInput(event.target.value)}
									placeholder="https://docs.google.com/spreadsheets/d/..."
									disabled={isSavingSheet}
								/>
								<Button
									type="button"
									size="sm"
									onClick={() => saveSheetLink(sheetLinkInput)}
									disabled={isSavingSheet || isSyncing || sheetLinkInput.trim() === sheetSource.url}
									className="shrink-0"
								>
									{isSavingSheet ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Link2 className="h-4 w-4 mr-2" />}
									Save link
								</Button>
								{sheetSource.url && (
									<Button
										type="button"
										size="sm"
										variant="ghost"
										onClick={() => saveSheetLink("")}
										disabled={isSavingSheet || isSyncing}
										className="shrink-0"
									>
										{sheetSource.hasDefault ? "Use default sheet" : "Remove link"}
									</Button>
								)}
							</div>
							<p className="text-xs text-muted-foreground">
								{sheetSource.url
									? `Syncing from your sheet${sheetSource.name ? ` "${sheetSource.name}"` : ""}.`
									: sheetSource.hasDefault
										? "No link saved: syncing from the default data collection sheet."
										: "No link saved yet: paste your data collection sheet link to enable sync."}
								{sheetSource.serviceAccountEmail && (
									<>
										{" "}Share the sheet with <span className="font-mono">{sheetSource.serviceAccountEmail}</span> (Viewer) before saving.
									</>
								)}
							</p>
						</div>
					</div>

					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<Button
							type="button"
							variant={uploadType === "emissions" ? "default" : "outline"}
							onClick={() => {
								setUploadType("emissions");
								setError("");
								setSuccess("");
								clearPreview();
							}}
							className="justify-start"
						>
							<FileText className="h-4 w-4" />
							Emission Data
						</Button>
						<Button
							type="button"
							variant={uploadType === "people" ? "default" : "outline"}
							onClick={() => {
								setUploadType("people");
								setError("");
								setSuccess("");
								clearPreview();
							}}
							className="justify-start"
						>
							<Users className="h-4 w-4" />
							People / Students Template
						</Button>
					</div>

					{uploadType === "emissions" && (
						<div className="space-y-2">
							<label className="block text-sm font-medium">Facility for Uploaded Entries</label>
							<Select value={facility} onValueChange={setFacility}>
								<SelectTrigger>
									<SelectValue placeholder="Select facility" />
								</SelectTrigger>
								<SelectContent>
									{facilityOptions.map((option) => (
										<SelectItem key={option.value} value={option.value}>
											{option.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<p className="text-xs text-muted-foreground">
								This facility will be applied to all uploaded emission entries unless the file includes a Facility column.
							</p>
						</div>
					)}

					{/* File Upload Section */}
					<div className="space-y-2">
						<label className="block text-sm font-medium">
							{uploadType === "people" ? "Upload People Template" : "Upload Document"}
						</label>
						<div className="border-2 border-dashed border-gray-300 rounded-lg p-8 text-center hover:border-blue-500 transition">
							<input
								ref={fileInputRef}
								type="file"
								accept={uploadType === "people" ? ".xlsx,.xls" : ".csv,.pdf,.docx,.xlsx,.xls"}
								onChange={handleFileChange}
								disabled={isUploading}
								className="hidden"
								id="file-upload"
							/>
							<label
								htmlFor="file-upload"
								className="cursor-pointer flex flex-col items-center gap-2"
							>
								<FileText className="h-8 w-8 text-gray-400" />
								<span className="text-sm font-medium">
									Click to upload or drag and drop
								</span>
								<span className="text-xs text-gray-500">
									{uploadType === "people"
										? "Upload Template UTM Data People.xlsx"
										: "CSV (recommended), PDF, DOCX, or Excel supported"}
								</span>
							</label>
						</div>

						{fileName && (
							<div className="flex items-center gap-2 p-3 bg-blue-50 rounded">
								<FileText className="h-4 w-4 text-blue-600" />
								<span className="text-sm text-blue-900">{fileName}</span>
							</div>
						)}
					</div>

					{/* Error Alert */}
					{error && (
						<Alert variant="destructive">
							<XCircle className="h-4 w-4" />
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}

					{/* Success Alert */}
					{success && (
						<Alert className="border-green-200 bg-green-50">
							<CheckCircle className="h-4 w-4 text-green-600" />
							<AlertDescription className="text-green-800">{success}</AlertDescription>
						</Alert>
					)}

					{/* Processing Status */}
					{isProcessing && (
						<Alert className="border-blue-200 bg-blue-50">
							<Loader2 className="h-4 w-4 text-blue-600 animate-spin" />
							<AlertDescription className="text-blue-800">
								{processingStatus}
							</AlertDescription>
						</Alert>
					)}

					{/* Extracted Data Preview */}
					{extractedData.length > 0 && (
						<div className="space-y-3">
							<div className="flex justify-between items-center">
								<h3 className="font-semibold">
									Preview ({extractedData.length} entries)
								</h3>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => {
										setExtractedData([]);
										setFileName("");
										if (fileInputRef.current) fileInputRef.current.value = "";
									}}
								>
									Clear
								</Button>
							</div>

							<div className="overflow-y-auto max-h-[400px] border rounded-lg">
								<table className="w-full text-sm border-collapse">
									<thead className="sticky top-0 bg-gray-50">
										<tr className="border-b">
											<th className="text-left p-2">Activity Type</th>
											<th className="text-left p-2">Scope</th>
											<th className="text-left p-2">Quantity</th>
											<th className="text-left p-2">Unit</th>
											<th className="text-left p-2">Facility</th>
											<th className="text-left p-2">Date</th>
										</tr>
									</thead>
									<tbody>
										{extractedData.map((item, idx) => (
											<tr key={idx} className="border-b hover:bg-gray-50">
												<td className="p-2">{item["Activity Type"]}</td>
												<td className="p-2">{item.Scope}</td>
												<td className="p-2">{item.Quantity}</td>
												<td className="p-2">{item.Unit}</td>
												<td className="p-2">{item.Facility || facility}</td>
												<td className="p-2">{item.Date || "-"}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>

							{/* Insert Button (a sheet sync saves everything with one button below) */}
							{!syncFileId && (
								<Button
									onClick={handleBulkInsert}
									disabled={!user || isProcessing}
									className="w-full bg-green-600 hover:bg-green-700"
								>
									{!user ? (
										"Login Required"
									) : isProcessing ? (
										<>
											<Loader2 className="h-4 w-4 animate-spin mr-2" />
											Processing...
										</>
									) : (
										<>
											<CheckCircle className="h-4 w-4 mr-2" />
											Insert {extractedData.length} Entries
										</>
									)}
								</Button>
							)}
						</div>
					)}

					{extractedStudentData.length > 0 && (
						<div className="space-y-3">
							<div className="flex justify-between items-center">
								<h3 className="font-semibold">
									Student Preview ({extractedStudentData.length} records)
								</h3>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => {
										setExtractedStudentData([]);
										setFileName("");
										if (fileInputRef.current) fileInputRef.current.value = "";
									}}
								>
									Clear
								</Button>
							</div>

							<div className="overflow-y-auto max-h-[400px] border rounded-lg">
								<table className="w-full text-sm border-collapse">
									<thead className="sticky top-0 bg-gray-50">
										<tr className="border-b">
											<th className="text-left p-2">Date</th>
											<th className="text-left p-2">Year</th>
											<th className="text-left p-2">Month</th>
											<th className="text-left p-2">Students</th>
										</tr>
									</thead>
									<tbody>
										{extractedStudentData.map((item, idx) => (
											<tr key={`${item.Date}-${idx}`} className="border-b hover:bg-gray-50">
												<td className="p-2">{item.Date}</td>
												<td className="p-2">{item.Year}</td>
												<td className="p-2">{item.Month}</td>
												<td className="p-2">{item.Students.toLocaleString()}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>

							{!syncFileId && (
								<Button
									onClick={handleStudentBulkInsert}
									disabled={!user || isProcessing}
									className="w-full bg-green-600 hover:bg-green-700"
								>
									{!user ? (
										"Login Required"
									) : isProcessing ? (
										<>
											<Loader2 className="h-4 w-4 animate-spin mr-2" />
											Processing...
										</>
									) : (
										<>
											<CheckCircle className="h-4 w-4 mr-2" />
											Save {extractedStudentData.length} Student Records
										</>
									)}
								</Button>
							)}
						</div>
					)}

					{syncFileId && (extractedData.length > 0 || extractedStudentData.length > 0) && (
						<Button
							onClick={handleSyncSave}
							disabled={!user || isProcessing}
							className="w-full bg-green-600 hover:bg-green-700"
						>
							{!user ? (
								"Login Required"
							) : isProcessing ? (
								<>
									<Loader2 className="h-4 w-4 animate-spin mr-2" />
									Processing...
								</>
							) : (
								<>
									<CheckCircle className="h-4 w-4 mr-2" />
									Save Synced Data ({extractedData.length} entries, {extractedStudentData.length} student records)
								</>
							)}
						</Button>
					)}

					{/* Upload Button */}
					<Button
						onClick={() => fileInputRef.current?.click()}
						disabled={isUploading}
						className="w-full"
					>
						{isUploading ? (
							<>
								<Loader2 className="h-4 w-4 animate-spin mr-2" />
								Extracting Data...
							</>
						) : (
							<>
								<Upload className="h-4 w-4 mr-2" />
								{fileName ? "Choose Different File" : uploadType === "people" ? "Select People Template" : "Select File"}
							</>
						)}
					</Button>
				</CardContent>
			</Card>

			{/* Instructions Card */}
			<Card>
				<CardHeader>
					<CardTitle className="text-base">How to Use Bulk Upload</CardTitle>
				</CardHeader>
				<CardContent className="space-y-2 text-sm">
					<p>
						<strong>1. Prepare Document:</strong> Create a CSV file (recommended), PDF, or Word document 
						with emission data in the following format:
					</p>
					<ul className="list-disc list-inside ml-2 space-y-1">
						<li>Column 1: Activity Type (e.g., Electricity, Diesel)</li>
						<li>Column 2: Scope (1, 2, or 3)</li>
						<li>Column 3: Quantity (number)</li>
						<li>Column 4: Unit (kWh, liters, km, etc.)</li>
						<li>Optional: Facility (Facility 1 or Facility 2)</li>
					</ul>
					<p className="mt-3 text-xs text-gray-600">
						💡 <strong>Tip:</strong> CSV files work instantly. PDF/Word files require Gemini API key. 
						For student numbers, choose People / Students Template and upload the UTM people Excel template directly.
					</p>
					<p className="mt-3">
						<strong>2. Upload File:</strong> Click "Select File" and choose your prepared document, or select the people template mode for student counts.
					</p>
					<p>
						<strong>3. Review Data:</strong> Check the preview table to ensure all entries
						are correctly extracted
					</p>
					<p>
						<strong>4. Insert Entries:</strong> Click "Insert Entries" to add all records to
						your dashboard
					</p>
				</CardContent>
			</Card>
		</div>
	);
}
