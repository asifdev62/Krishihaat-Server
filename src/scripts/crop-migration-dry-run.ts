import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { CROP_CATEGORIES } from "../modules/crop/crop.model.js";

type DocumentRecord = Record<string, unknown>;
type CursorLike<T> = { toArray(): Promise<T[]> };

export interface ReadOnlyCollection {
  find(filter: DocumentRecord): CursorLike<DocumentRecord>;
  listIndexes(): CursorLike<DocumentRecord>;
}

export interface DryRunCollections {
  crops: ReadOnlyCollection;
  batches: ReadOnlyCollection;
}

export interface DryRunSnapshot {
  crops: DocumentRecord[];
  batches: DocumentRecord[];
  cropIndexes: DocumentRecord[];
  batchIndexes: DocumentRecord[];
}

export type CategoryResolution =
  | { state: "UNCHANGED"; category: string }
  | { state: "MAPPED"; category: string; before: string }
  | { state: "MANUAL_REVIEW"; reason: string };

export interface ProposedCategoryChange {
  cropId: string | null;
  cropName: string | null;
  before: string;
  after: string;
  reason: "LEGACY_CATEGORY_MAPPING";
}

export interface ManualReviewCategory {
  cropId: string | null;
  cropName: string | null;
  currentCategory: string | null;
  reason: "MISSING_OR_INVALID_CATEGORY" | "UNMAPPED_CATEGORY";
}

export interface ProposedSeasonChange {
  cropId: string | null;
  cropName: string | null;
  before: {
    season: unknown;
    seasons: unknown;
  };
  after: {
    season: string;
  };
  reason:
    | "NORMALIZE_SEASON_WHITESPACE"
    | "CONVERT_SINGLE_LEGACY_SEASON"
    | "JOIN_LEGACY_SEASONS";
}

export interface InvalidSeasonRecord {
  cropId: string | null;
  cropName: string | null;
  season: unknown;
  seasons: unknown;
  reason:
    | "INVALID_SEASON_TYPE"
    | "SEASON_EXCEEDS_100_CHARACTERS"
    | "INVALID_LEGACY_SEASONS_TYPE"
    | "INVALID_LEGACY_SEASON_ENTRY"
    | "JOINED_SEASON_EXCEEDS_100_CHARACTERS"
    | "CONFLICTING_SEASON_VALUES";
}

export interface BatchCategoryMismatch {
  batchId: string | null;
  cropId: string;
  cropName: string | null;
  cropCategory: string;
  batchStatus: string | null;
  before: unknown;
  after: string;
  recommendedAction: "SYNC_BATCH_CATEGORY_FROM_CROP";
  note: "Recommended for all linked batches; cropName is not changed by migration.";
}

export interface DanglingBatchReference {
  batchId: string | null;
  cropId: string;
  batchStatus: string | null;
  category: unknown;
  reason: "CROP_NOT_FOUND";
}

export interface InvalidBatchCropReference {
  batchId: string | null;
  cropId: unknown;
  batchStatus: string | null;
  category: unknown;
  reason: "MISSING_CROP_REFERENCE" | "MALFORMED_CROP_REFERENCE";
}

export interface BatchAwaitingCropCategoryResolution {
  batchId: string | null;
  cropId: string;
  cropName: string | null;
  batchStatus: string | null;
  batchCategory: unknown;
  currentCropCategory: string | null;
  reason: "CROP_CATEGORY_REQUIRES_MANUAL_REVIEW";
}

export interface DuplicateNormalizedCropNameGroup {
  normalizedName: string;
  crops: Array<{
    cropId: string | null;
    name: string;
  }>;
}

export interface IndexSummary {
  name: string;
  key: Record<string, number | string>;
  unique: boolean;
  sparse?: boolean;
}

export interface IndexChecks {
  cropsNameUniqueIndexPresent: boolean;
  cropsNameUniqueIndexNames: string[];
  legacySlugIndexPresent: boolean;
  legacySlugIndexNames: string[];
  obsoleteLegacyCropIndexNames: string[];
  batchesCropIdIndexPresent: boolean;
}

export interface CropMigrationDryRunReport {
  mode: "READ_ONLY_DRY_RUN";
  generatedAt: string;
  readiness: {
    status: "READY" | "NEEDS_REVIEW";
    reasons: string[];
    warnings: string[];
  };
  summary: {
    totalCrops: number;
    totalBatches: number;
    proposedCategoryChangeCount: number;
    manualReviewCategoryCount: number;
    proposedSeasonChangeCount: number;
    invalidSeasonRecordCount: number;
    batchCategoryMismatchCount: number;
    danglingBatchReferenceCount: number;
    invalidBatchCropReferenceCount: number;
    batchesAwaitingCropCategoryResolutionCount: number;
    duplicateNormalizedNameGroupCount: number;
  };
  currentCategoryDistribution: Record<string, number>;
  proposedCategoryChanges: ProposedCategoryChange[];
  manualReviewCategories: ManualReviewCategory[];
  proposedSeasonChanges: ProposedSeasonChange[];
  invalidSeasonRecords: InvalidSeasonRecord[];
  batchCategoryMismatches: BatchCategoryMismatch[];
  danglingBatchReferences: DanglingBatchReference[];
  invalidBatchCropReferences: InvalidBatchCropReference[];
  batchesAwaitingCropCategoryResolution: BatchAwaitingCropCategoryResolution[];
  duplicateNormalizedCropNames: DuplicateNormalizedCropNameGroup[];
  indexes: {
    crops: IndexSummary[];
    batches: IndexSummary[];
    checks: IndexChecks;
  };
}

export interface DryRunCliOptions {
  outputPath: string | null;
  help: boolean;
}

class DryRunUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DryRunUsageError";
  }
}

const AUTO_CATEGORY_MAPPINGS: Readonly<Record<string, string>> = {
  Fruits: "Fruit",
  Vegetables: "Vegetable",
  "Rice & Grains": "Rice & Grain",
  Spices: "Spice",
  "Fish & Seafood": "Fish",
  "Honey & Natural Sweeteners": "Honey & Dairy",
};

const VALID_CATEGORY_SET = new Set<string>(CROP_CATEGORIES);
const MAX_SEASON_LENGTH = 100;
const OBJECT_ID_HEX_PATTERN = /^[0-9a-fA-F]{24}$/;

const HELP_TEXT = [
  "Usage: npx tsx src/scripts/crop-migration-dry-run.ts [--output <report.json>]",
  "",
  "Read-only crop migration dry-run.",
  "Reads crops, batches, and index metadata from MongoDB and prints a JSON report.",
  "No database writes are performed and no write modes are supported.",
  "",
  "Options:",
  "  --output <path>  Write the JSON report to a local .json file",
  "  --help           Show this help text",
].join("\n");

function isRecord(value: unknown): value is DocumentRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getDocumentId(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  if (
    typeof value === "object" &&
    value !== null &&
    "toHexString" in value &&
    typeof (value as { toHexString?: unknown }).toHexString === "function"
  ) {
    try {
      return (value as { toHexString(): string }).toHexString();
    } catch {
      return null;
    }
  }

  return null;
}

function getStringField(
  record: DocumentRecord,
  field: string
): string | null {
  const value = record[field];
  return typeof value === "string" ? value : null;
}

function getCropId(record: DocumentRecord): string | null {
  return getDocumentId(record._id);
}

function getBatchId(record: DocumentRecord): string | null {
  return getDocumentId(record._id);
}

type BatchCropReferenceResolution =
  | { state: "VALID"; value: string }
  | { state: "MISSING" }
  | { state: "MALFORMED" };

function resolveBatchCropReference(
  value: unknown
): BatchCropReferenceResolution {
  if (value === undefined || value === null) {
    return { state: "MISSING" };
  }

  if (typeof value === "string") {
    if (value.length === 0 || value.trim().length === 0) {
      return { state: "MISSING" };
    }

    return OBJECT_ID_HEX_PATTERN.test(value)
      ? { state: "VALID", value: value.toLowerCase() }
      : { state: "MALFORMED" };
  }

  if (typeof value === "object") {
    const rawId = getDocumentId(value);
    if (rawId && OBJECT_ID_HEX_PATTERN.test(rawId)) {
      return { state: "VALID", value: rawId.toLowerCase() };
    }
  }

  return { state: "MALFORMED" };
}

function toSafeReportValue(value: unknown): unknown {
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value ?? null;
  }

  if (Array.isArray(value)) {
    return value.map((item) =>
      item === null ||
      typeof item === "string" ||
      typeof item === "number" ||
      typeof item === "boolean"
        ? item
        : "<unsupported>"
    );
  }

  return "<object>";
}

function getSafeRawValue(value: unknown): unknown {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => toSafeReportValue(item));
  }

  if (value === undefined) {
    return null;
  }

  return "<object>";
}

function normalizeCropNameForDuplicates(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function resolveCropCategory(category: unknown): CategoryResolution {
  if (typeof category !== "string" || category.length === 0) {
    return { state: "MANUAL_REVIEW", reason: "MISSING_OR_INVALID_CATEGORY" };
  }

  if (VALID_CATEGORY_SET.has(category)) {
    return { state: "UNCHANGED", category };
  }

  if (Object.prototype.hasOwnProperty.call(AUTO_CATEGORY_MAPPINGS, category)) {
    return {
      state: "MAPPED",
      category: AUTO_CATEGORY_MAPPINGS[category],
      before: category,
    };
  }

  return { state: "MANUAL_REVIEW", reason: "UNMAPPED_CATEGORY" };
}

type SeasonResolution =
  | {
      state: "UNCHANGED";
    }
  | {
      state: "CHANGE";
      beforeSeason: unknown;
      beforeSeasons: unknown;
      after: string;
      reason:
        | "NORMALIZE_SEASON_WHITESPACE"
        | "CONVERT_SINGLE_LEGACY_SEASON"
        | "JOIN_LEGACY_SEASONS";
    }
  | {
      state: "INVALID";
      reason: InvalidSeasonRecord["reason"];
    };

function getSeasonPresence(
  crop: DocumentRecord
): { season: unknown; isPresent: boolean; isEmpty: boolean } {
  const season = crop.season;

  if (season === undefined || season === null) {
    return { season: null, isPresent: false, isEmpty: true };
  }

  if (typeof season !== "string") {
    return { season, isPresent: true, isEmpty: false };
  }

  const trimmed = season.trim();
  if (trimmed.length === 0) {
    return { season, isPresent: false, isEmpty: true };
  }

  return { season, isPresent: true, isEmpty: false };
}

function resolveLegacySeasons(
  legacySeasons: unknown
):
  | { state: "ABSENT" }
  | { state: "VALID"; value: string; entryCount: number }
  | { state: "INVALID"; reason: InvalidSeasonRecord["reason"] } {
  if (legacySeasons === undefined || legacySeasons === null) {
    return { state: "ABSENT" };
  }

  if (!Array.isArray(legacySeasons)) {
    return { state: "INVALID", reason: "INVALID_LEGACY_SEASONS_TYPE" };
  }

  if (legacySeasons.length === 0) {
    return { state: "ABSENT" };
  }

  const normalizedEntries: string[] = [];

  for (const entry of legacySeasons) {
    if (typeof entry !== "string") {
      return { state: "INVALID", reason: "INVALID_LEGACY_SEASON_ENTRY" };
    }

    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_SEASON_LENGTH) {
      return { state: "INVALID", reason: "INVALID_LEGACY_SEASON_ENTRY" };
    }

    normalizedEntries.push(trimmed);
  }

  const joined = normalizedEntries.join(", ");
  if (joined.length > MAX_SEASON_LENGTH) {
    return {
      state: "INVALID",
      reason: "JOINED_SEASON_EXCEEDS_100_CHARACTERS",
    };
  }

  return {
    state: "VALID",
    value: joined,
    entryCount: normalizedEntries.length,
  };
}

export function resolveCropSeason(crop: DocumentRecord): SeasonResolution {
  const current = getSeasonPresence(crop);
  const legacy = resolveLegacySeasons(crop.seasons);

  if (current.isPresent && typeof current.season === "string") {
    if (current.season.trim().length > MAX_SEASON_LENGTH) {
      return { state: "INVALID", reason: "SEASON_EXCEEDS_100_CHARACTERS" };
    }
  } else if (current.isPresent) {
    return { state: "INVALID", reason: "INVALID_SEASON_TYPE" };
  }

  if (legacy.state === "INVALID") {
    return { state: "INVALID", reason: legacy.reason };
  }

  if (current.isPresent) {
    const currentValue = current.season as string;

    if (legacy.state === "VALID" && currentValue.trim() !== legacy.value) {
      return { state: "INVALID", reason: "CONFLICTING_SEASON_VALUES" };
    }

    const normalizedSeason = currentValue.trim();
    if (normalizedSeason !== currentValue) {
      return {
        state: "CHANGE",
        beforeSeason: crop.season ?? null,
        beforeSeasons: toSafeReportValue(crop.seasons ?? null),
        after: normalizedSeason,
        reason: "NORMALIZE_SEASON_WHITESPACE",
      };
    }

    return { state: "UNCHANGED" };
  }

  if (legacy.state === "VALID") {
    return {
      state: "CHANGE",
      beforeSeason: crop.season ?? null,
      beforeSeasons: toSafeReportValue(crop.seasons ?? null),
      after: legacy.value,
      reason:
        legacy.entryCount === 1
          ? "CONVERT_SINGLE_LEGACY_SEASON"
          : "JOIN_LEGACY_SEASONS",
    };
  }

  return { state: "UNCHANGED" };
}

function summarizeIndexes(
  indexes: DocumentRecord[]
): IndexSummary[] {
  return indexes
    .map((index): IndexSummary => {
      const keySource = isRecord(index.key) ? index.key : {};
      const key: Record<string, number | string> = {};

      for (const [field, direction] of Object.entries(keySource)) {
        key[field] =
          typeof direction === "number" || typeof direction === "string"
            ? direction
            : String(direction);
      }

      const summary: IndexSummary = {
        name:
          typeof index.name === "string" && index.name.length > 0
            ? index.name
            : "<unnamed>",
        key,
        unique: index.unique === true,
      };

      if (index.sparse === true) {
        summary.sparse = true;
      }

      return summary;
    })
    .sort((first, second) => first.name.localeCompare(second.name));
}

function getIndexFieldNames(index: IndexSummary): string[] {
  return Object.keys(index.key);
}

function buildIndexChecks(
  cropIndexes: IndexSummary[],
  batchIndexes: IndexSummary[]
): IndexChecks {
  const cropsNameUniqueIndexNames = cropIndexes
    .filter(
      (index) =>
        index.unique && getIndexFieldNames(index).includes("name")
    )
    .map((index) => index.name);

  const legacySlugIndexNames = cropIndexes
    .filter(
      (index) =>
        index.name === "slug_1" ||
        getIndexFieldNames(index).includes("slug")
    )
    .map((index) => index.name);

  const obsoleteLegacyCropIndexNames = cropIndexes
    .filter(
      (index) =>
        index.name === "slug_1" ||
        index.name === "originDistricts_1" ||
        index.name === "seasons_1" ||
        getIndexFieldNames(index).some((field) =>
          ["slug", "originDistricts", "seasons"].includes(field)
        )
    )
    .map((index) => index.name);

  return {
    cropsNameUniqueIndexPresent: cropsNameUniqueIndexNames.length > 0,
    cropsNameUniqueIndexNames,
    legacySlugIndexPresent: legacySlugIndexNames.length > 0,
    legacySlugIndexNames,
    obsoleteLegacyCropIndexNames: [...new Set(obsoleteLegacyCropIndexNames)].sort(
      (first, second) => first.localeCompare(second)
    ),
    batchesCropIdIndexPresent: batchIndexes.some((index) =>
      getIndexFieldNames(index).includes("cropId")
    ),
  };
}

function buildCategoryDistribution(
  crops: DocumentRecord[]
): Record<string, number> {
  const distribution = new Map<string, number>();

  for (const crop of crops) {
    const category = crop.category;
    const key =
      typeof category === "string" && category.length > 0
        ? category
        : "<missing_or_invalid>";

    distribution.set(key, (distribution.get(key) ?? 0) + 1);
  }

  return Object.fromEntries(
    [...distribution.entries()].sort(([first], [second]) =>
      first.localeCompare(second)
    )
  );
}

function buildDuplicateNormalizedCropNameGroups(
  crops: DocumentRecord[]
): DuplicateNormalizedCropNameGroup[] {
  const groups = new Map<
    string,
    Array<{ cropId: string | null; name: string }>
  >();

  for (const crop of crops) {
    const name = crop.name;
    if (typeof name !== "string") {
      continue;
    }

    const normalizedName = normalizeCropNameForDuplicates(name);
    if (normalizedName.length === 0) {
      continue;
    }

    const existing = groups.get(normalizedName) ?? [];
    existing.push({
      cropId: getCropId(crop),
      name,
    });
    groups.set(normalizedName, existing);
  }

  return [...groups.entries()]
    .filter(([, entries]) => entries.length > 1)
    .map(([normalizedName, entries]) => ({
      normalizedName,
      crops: entries,
    }))
    .sort((first, second) =>
      first.normalizedName.localeCompare(second.normalizedName)
    );
}

export function createCropMigrationDryRunReport(
  snapshot: DryRunSnapshot,
  options: { generatedAt?: string } = {}
): CropMigrationDryRunReport {
  const proposedCategoryChanges: ProposedCategoryChange[] = [];
  const manualReviewCategories: ManualReviewCategory[] = [];
  const proposedSeasonChanges: ProposedSeasonChange[] = [];
  const invalidSeasonRecords: InvalidSeasonRecord[] = [];

  const categoryById = new Map<string, CategoryResolution>();

  for (const crop of snapshot.crops) {
    const cropId = getCropId(crop);
    const cropName = getStringField(crop, "name");
    const categoryResolution = resolveCropCategory(crop.category);

    if (cropId) {
      categoryById.set(cropId.toLowerCase(), categoryResolution);
    }

    if (categoryResolution.state === "MAPPED") {
      proposedCategoryChanges.push({
        cropId,
        cropName,
        before: categoryResolution.before,
        after: categoryResolution.category,
        reason: "LEGACY_CATEGORY_MAPPING",
      });
    } else if (categoryResolution.state === "MANUAL_REVIEW") {
      manualReviewCategories.push({
        cropId,
        cropName,
        currentCategory:
          typeof crop.category === "string" ? crop.category : null,
        reason: categoryResolution.reason as
          | "MISSING_OR_INVALID_CATEGORY"
          | "UNMAPPED_CATEGORY",
      });
    }

    const seasonResolution = resolveCropSeason(crop);

    if (seasonResolution.state === "CHANGE") {
      proposedSeasonChanges.push({
        cropId,
        cropName,
        before: {
          season: seasonResolution.beforeSeason,
          seasons: seasonResolution.beforeSeasons,
        },
        after: {
          season: seasonResolution.after,
        },
        reason: seasonResolution.reason,
      });
    } else if (seasonResolution.state === "INVALID") {
      invalidSeasonRecords.push({
        cropId,
        cropName,
        season: toSafeReportValue(crop.season ?? null),
        seasons: toSafeReportValue(crop.seasons ?? null),
        reason: seasonResolution.reason,
      });
    }
  }

  const batchCategoryMismatches: BatchCategoryMismatch[] = [];
  const danglingBatchReferences: DanglingBatchReference[] = [];
  const invalidBatchCropReferences: InvalidBatchCropReference[] = [];
  const batchesAwaitingCropCategoryResolution: BatchAwaitingCropCategoryResolution[] =
    [];

  const cropById = new Map<string, DocumentRecord>();
  for (const crop of snapshot.crops) {
    const cropId = getCropId(crop);
    if (cropId) {
      cropById.set(cropId.toLowerCase(), crop);
    }
  }

  for (const batch of snapshot.batches) {
    const batchId = getBatchId(batch);
    const batchStatus = getStringField(batch, "status");
    const rawCropId = batch.cropId;
    const referenceResolution = resolveBatchCropReference(rawCropId);

    if (referenceResolution.state !== "VALID") {
      invalidBatchCropReferences.push({
        batchId,
        cropId: toSafeReportValue(rawCropId),
        batchStatus,
        category: toSafeReportValue(batch.category ?? null),
        reason:
          referenceResolution.state === "MISSING"
            ? "MISSING_CROP_REFERENCE"
            : "MALFORMED_CROP_REFERENCE",
      });
      continue;
    }

    const cropReference = referenceResolution.value;
    const crop = cropById.get(cropReference);
    if (!crop) {
      danglingBatchReferences.push({
        batchId,
        cropId: cropReference,
        batchStatus,
        category: toSafeReportValue(batch.category ?? null),
        reason: "CROP_NOT_FOUND",
      });
      continue;
    }

    const resolution = categoryById.get(cropReference);
    if (!resolution || resolution.state === "MANUAL_REVIEW") {
      batchesAwaitingCropCategoryResolution.push({
        batchId,
        cropId: cropReference,
        cropName: getStringField(crop, "name"),
        batchStatus,
        batchCategory: toSafeReportValue(batch.category ?? null),
        currentCropCategory:
          typeof crop.category === "string" ? crop.category : null,
        reason: "CROP_CATEGORY_REQUIRES_MANUAL_REVIEW",
      });
      continue;
    }

    const migratedCategory = resolution.category;
    if (batch.category !== migratedCategory) {
      batchCategoryMismatches.push({
        batchId,
        cropId: cropReference,
        cropName: getStringField(crop, "name"),
        cropCategory: migratedCategory,
        batchStatus,
        before: toSafeReportValue(batch.category ?? null),
        after: migratedCategory,
        recommendedAction: "SYNC_BATCH_CATEGORY_FROM_CROP",
        note: "Recommended for all linked batches; cropName is not changed by migration.",
      });
    }
  }

  const duplicateNormalizedCropNames =
    buildDuplicateNormalizedCropNameGroups(snapshot.crops);

  const cropIndexSummaries = summarizeIndexes(snapshot.cropIndexes);
  const batchIndexSummaries = summarizeIndexes(snapshot.batchIndexes);
  const indexChecks = buildIndexChecks(
    cropIndexSummaries,
    batchIndexSummaries
  );

  const reasons: string[] = [];
  const warnings: string[] = [];

  if (manualReviewCategories.length > 0) {
    reasons.push(
      `${manualReviewCategories.length} crop(s) have categories requiring manual review.`
    );
  }

  if (invalidSeasonRecords.length > 0) {
    reasons.push(
      `${invalidSeasonRecords.length} crop(s) have invalid or conflicting season data.`
    );
  }

  if (duplicateNormalizedCropNames.length > 0) {
    reasons.push(
      `${duplicateNormalizedCropNames.length} duplicate normalized crop name group(s) require manual review.`
    );
  }

  if (danglingBatchReferences.length > 0) {
    reasons.push(
      `${danglingBatchReferences.length} batch(es) reference a missing crop.`
    );
  }

  if (invalidBatchCropReferences.length > 0) {
    reasons.push(
      `${invalidBatchCropReferences.length} batch(es) have a missing or malformed crop reference.`
    );
  }

  if (batchCategoryMismatches.length > 0) {
    reasons.push(
      `${batchCategoryMismatches.length} linked batch(es) have category mismatches requiring reconciliation.`
    );
  }

  if (!indexChecks.cropsNameUniqueIndexPresent) {
    reasons.push("Crops unique name index is missing.");
  }

  if (indexChecks.legacySlugIndexPresent) {
    reasons.push(
      "Obsolete legacy slug index is present and must be removed before creating crops without slug."
    );
  }

  const nonSlugObsoleteIndexes =
    indexChecks.obsoleteLegacyCropIndexNames.filter(
      (name) => !indexChecks.legacySlugIndexNames.includes(name)
    );
  if (nonSlugObsoleteIndexes.length > 0) {
    warnings.push(
      `Obsolete legacy crop index(es) present: ${nonSlugObsoleteIndexes.join(", ")}.`
    );
  }

  if (!indexChecks.batchesCropIdIndexPresent) {
    warnings.push("Batches cropId index is missing.");
  }

  return {
    mode: "READ_ONLY_DRY_RUN",
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    readiness: {
      status: reasons.length === 0 ? "READY" : "NEEDS_REVIEW",
      reasons,
      warnings,
    },
    summary: {
      totalCrops: snapshot.crops.length,
      totalBatches: snapshot.batches.length,
      proposedCategoryChangeCount: proposedCategoryChanges.length,
      manualReviewCategoryCount: manualReviewCategories.length,
      proposedSeasonChangeCount: proposedSeasonChanges.length,
      invalidSeasonRecordCount: invalidSeasonRecords.length,
      batchCategoryMismatchCount: batchCategoryMismatches.length,
      danglingBatchReferenceCount: danglingBatchReferences.length,
      invalidBatchCropReferenceCount: invalidBatchCropReferences.length,
      batchesAwaitingCropCategoryResolutionCount:
        batchesAwaitingCropCategoryResolution.length,
      duplicateNormalizedNameGroupCount: duplicateNormalizedCropNames.length,
    },
    currentCategoryDistribution: buildCategoryDistribution(snapshot.crops),
    proposedCategoryChanges,
    manualReviewCategories,
    proposedSeasonChanges,
    invalidSeasonRecords,
    batchCategoryMismatches,
    danglingBatchReferences,
    invalidBatchCropReferences,
    batchesAwaitingCropCategoryResolution,
    duplicateNormalizedCropNames,
    indexes: {
      crops: cropIndexSummaries,
      batches: batchIndexSummaries,
      checks: indexChecks,
    },
  };
}

export async function readDryRunSnapshot(
  collections: DryRunCollections
): Promise<DryRunSnapshot> {
  const [crops, batches, cropIndexes, batchIndexes] = await Promise.all([
    collections.crops.find({}).toArray(),
    collections.batches.find({}).toArray(),
    collections.crops.listIndexes().toArray(),
    collections.batches.listIndexes().toArray(),
  ]);

  return {
    crops,
    batches,
    cropIndexes,
    batchIndexes,
  };
}

export function serializeDryRunReport(
  report: CropMigrationDryRunReport
): string {
  return JSON.stringify(report, null, 2);
}

export function parseDryRunArguments(args: string[]): DryRunCliOptions {
  let outputPath: string | null = null;
  let help = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];

    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }

    if (argument === "--output") {
      const value = args[index + 1];
      if (!value || value.startsWith("-")) {
        throw new DryRunUsageError("--output requires a file path.");
      }
      outputPath = value;
      index += 1;
      continue;
    }

    if (argument.startsWith("--output=")) {
      const value = argument.slice("--output=".length);
      if (value.length === 0) {
        throw new DryRunUsageError("--output requires a file path.");
      }
      outputPath = value;
      continue;
    }

    throw new DryRunUsageError(
      "Unknown argument. This script is read-only and supports only --output and --help."
    );
  }

  return { outputPath, help };
}

export function validateReportOutputPath(outputPath: string): string {
  const resolved = path.resolve(outputPath);
  const baseName = path.basename(resolved).toLowerCase();
  const protectedNames = new Set([
    ".env",
    ".env.example",
    ".env.local",
    "readme.md",
    "requirements.md",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ]);

  if (
    baseName === ".env" ||
    baseName.startsWith(".env.") ||
    protectedNames.has(baseName)
  ) {
    throw new DryRunUsageError(
      "Refusing to write the dry-run report to a protected file path."
    );
  }

  if (path.extname(resolved).toLowerCase() !== ".json") {
    throw new DryRunUsageError(
      "Dry-run report output must use a .json file extension."
    );
  }

  return resolved;
}

export function readMongoConnectionUrl(
  source: NodeJS.ProcessEnv = process.env
): string {
  const mongodbUrl = source.MONGODB_URL;
  if (!mongodbUrl || mongodbUrl.trim().length === 0) {
    throw new DryRunUsageError("MONGODB_URL is required in the environment.");
  }

  return mongodbUrl;
}

function hasNodeErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

export async function ensureReportOutputAvailable(
  outputPath: string
): Promise<void> {
  try {
    await access(outputPath);
  } catch (error) {
    if (hasNodeErrorCode(error, "ENOENT")) {
      return;
    }

    throw new DryRunUsageError(
      "Unable to verify whether the report output path is available."
    );
  }

  throw new DryRunUsageError(
    "Report output file already exists; refusing to overwrite."
  );
}

export async function writeReportFile(
  outputPath: string,
  serializedReport: string
): Promise<void> {
  await mkdir(path.dirname(outputPath), { recursive: true });

  try {
    await writeFile(outputPath, `${serializedReport}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
  } catch (error) {
    if (hasNodeErrorCode(error, "EEXIST")) {
      throw new DryRunUsageError(
        "Report output file already exists; refusing to overwrite."
      );
    }

    throw error;
  }
}

function isDirectExecution(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }

  return (
    path.resolve(entryPath) ===
    path.resolve(fileURLToPath(import.meta.url))
  );
}

async function main(): Promise<void> {
  const options = parseDryRunArguments(process.argv.slice(2));

  if (options.help) {
    console.log(HELP_TEXT);
    return;
  }

  const outputPath = options.outputPath
    ? validateReportOutputPath(options.outputPath)
    : null;

  if (outputPath) {
    await ensureReportOutputAvailable(outputPath);
  }

  // Load the project's existing dotenv configuration without printing it.
  await import("../config/env.js");
  const mongodbUrl = readMongoConnectionUrl();

  const connection = mongoose.createConnection(mongodbUrl, {
    autoIndex: false,
    autoCreate: false,
  });

  await connection.asPromise();

  try {
    const database = connection.db;
    if (!database) {
      throw new DryRunUsageError("MongoDB database handle is unavailable.");
    }

    const snapshot = await readDryRunSnapshot({
      crops: database.collection("crops") as unknown as ReadOnlyCollection,
      batches: database.collection("batches") as unknown as ReadOnlyCollection,
    });
    const report = createCropMigrationDryRunReport(snapshot);
    const serializedReport = serializeDryRunReport(report);

    if (outputPath) {
      await writeReportFile(outputPath, serializedReport);
      console.log(
        `Read-only crop migration dry-run report written to ${outputPath}.`
      );
    } else {
      console.log(serializedReport);
    }
  } finally {
    await connection.close();
  }
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    if (error instanceof DryRunUsageError) {
      console.error(`Crop migration dry-run error: ${error.message}`);
    } else {
      const errorName =
        error instanceof Error && error.name ? error.name : "Error";
      console.error(
        `Crop migration dry-run failed safely (${errorName}). No database writes were performed.`
      );
    }
    process.exitCode = 1;
  });
}
