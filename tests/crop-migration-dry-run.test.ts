import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile as writeFileToDisk,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  createCropMigrationDryRunReport,
  ensureReportOutputAvailable,
  parseDryRunArguments,
  readDryRunSnapshot,
  readMongoConnectionUrl,
  resolveCropCategory,
  resolveCropSeason,
  serializeDryRunReport,
  validateReportOutputPath,
  writeReportFile,
  type DryRunSnapshot,
} from "../src/scripts/crop-migration-dry-run.js";

const CROP_A_ID = "64b000000000000000000001";
const CROP_B_ID = "64b000000000000000000002";
const CROP_C_ID = "64b000000000000000000003";
const MISSING_CROP_ID = "64b0000000000000000000ff";
const READY_CROP_ID = "64b000000000000000000010";

function buildSnapshot(
  overrides: Partial<DryRunSnapshot> = {}
): DryRunSnapshot {
  return {
    crops: [],
    batches: [],
    cropIndexes: [
      { name: "name_1", key: { name: 1 }, unique: true },
      {
        name: "isActive_1_category_1",
        key: { isActive: 1, category: 1 },
        unique: false,
      },
    ],
    batchIndexes: [{ name: "cropId_1", key: { cropId: 1 }, unique: false }],
    ...overrides,
  };
}

test("readDryRunSnapshot reads only crops, batches, and index metadata", async () => {
  const calls: string[] = [];
  const snapshot = await readDryRunSnapshot({
    crops: {
      find(filter) {
        calls.push("crops.find");
        assert.deepEqual(filter, {});
        return {
          async toArray() {
            return [{ _id: "crop-1", name: "Mango", category: "Fruit" }];
          },
        };
      },
      listIndexes() {
        calls.push("crops.listIndexes");
        return {
          async toArray() {
            return [{ name: "name_1", key: { name: 1 }, unique: true }];
          },
        };
      },
    },
    batches: {
      find(filter) {
        calls.push("batches.find");
        assert.deepEqual(filter, {});
        return {
          async toArray() {
            return [{ _id: "batch-1", cropId: "crop-1", category: "Fruit" }];
          },
        };
      },
      listIndexes() {
        calls.push("batches.listIndexes");
        return {
          async toArray() {
            return [{ name: "cropId_1", key: { cropId: 1 }, unique: false }];
          },
        };
      },
    },
  });

  assert.deepEqual(calls, [
    "crops.find",
    "batches.find",
    "crops.listIndexes",
    "batches.listIndexes",
  ]);
  assert.equal(snapshot.crops.length, 1);
  assert.equal(snapshot.batches.length, 1);
  assert.equal(snapshot.cropIndexes[0].name, "name_1");
  assert.equal(snapshot.batchIndexes[0].name, "cropId_1");
});

test("category resolution maps only the exact approved legacy values", () => {
  const expectedMappings: Array<[string, string]> = [
    ["Fruits", "Fruit"],
    ["Vegetables", "Vegetable"],
    ["Rice & Grains", "Rice & Grain"],
    ["Spices", "Spice"],
    ["Fish & Seafood", "Fish"],
    ["Honey & Natural Sweeteners", "Honey & Dairy"],
  ];

  for (const [legacy, target] of expectedMappings) {
    assert.deepEqual(resolveCropCategory(legacy), {
      state: "MAPPED",
      category: target,
      before: legacy,
    });
  }

  for (const category of [
    "Fruit",
    "Vegetable",
    "Rice & Grain",
    "Fish",
    "Honey & Dairy",
    "Spice",
  ]) {
    assert.deepEqual(resolveCropCategory(category), {
      state: "UNCHANGED",
      category,
    });
  }

  assert.deepEqual(resolveCropCategory("Leafy Greens"), {
    state: "MANUAL_REVIEW",
    reason: "UNMAPPED_CATEGORY",
  });
  assert.deepEqual(resolveCropCategory("Spices "), {
    state: "MANUAL_REVIEW",
    reason: "UNMAPPED_CATEGORY",
  });
  assert.deepEqual(resolveCropCategory("fruit"), {
    state: "MANUAL_REVIEW",
    reason: "UNMAPPED_CATEGORY",
  });
  assert.deepEqual(resolveCropCategory(""), {
    state: "MANUAL_REVIEW",
    reason: "MISSING_OR_INVALID_CATEGORY",
  });
  assert.deepEqual(resolveCropCategory(null), {
    state: "MANUAL_REVIEW",
    reason: "MISSING_OR_INVALID_CATEGORY",
  });
});

test("report includes category changes, manual-review categories, IDs, and distribution", () => {
  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [
        { _id: "crop-1", name: "Mango", category: "Fruits" },
        { _id: "crop-2", name: "Rice", category: "Rice & Grain" },
        { _id: "crop-3", name: "Greens", category: "Leafy Greens" },
        { _id: "crop-4", name: "Missing Category" },
      ],
    }),
    { generatedAt: "2026-01-01T00:00:00.000Z" }
  );

  assert.equal(report.mode, "READ_ONLY_DRY_RUN");
  assert.deepEqual(report.proposedCategoryChanges, [
    {
      cropId: "crop-1",
      cropName: "Mango",
      before: "Fruits",
      after: "Fruit",
      reason: "LEGACY_CATEGORY_MAPPING",
    },
  ]);
  assert.deepEqual(report.manualReviewCategories, [
    {
      cropId: "crop-3",
      cropName: "Greens",
      currentCategory: "Leafy Greens",
      reason: "UNMAPPED_CATEGORY",
    },
    {
      cropId: "crop-4",
      cropName: "Missing Category",
      currentCategory: null,
      reason: "MISSING_OR_INVALID_CATEGORY",
    },
  ]);
  assert.equal(report.currentCategoryDistribution.Fruits, 1);
  assert.equal(report.currentCategoryDistribution["Leafy Greens"], 1);
  assert.equal(report.currentCategoryDistribution["<missing_or_invalid>"], 1);
  assert.equal(report.summary.totalCrops, 4);
  assert.equal(report.summary.proposedCategoryChangeCount, 1);
  assert.equal(report.summary.manualReviewCategoryCount, 2);
  assert.equal(report.readiness.status, "NEEDS_REVIEW");
  assert.match(report.readiness.reasons.join(" "), /manual review/i);
});

test("season resolution handles valid strings, single and multiple legacy arrays", () => {
  const validStringCrop = { _id: "crop-string", season: "May to July" };
  assert.deepEqual(resolveCropSeason(validStringCrop), {
    state: "UNCHANGED",
  });

  const single = resolveCropSeason({
    _id: "crop-single",
    seasons: ["  May to July  "],
  });
  assert.deepEqual(single, {
    state: "CHANGE",
    beforeSeason: null,
    beforeSeasons: ["  May to July  "],
    after: "May to July",
    reason: "CONVERT_SINGLE_LEGACY_SEASON",
  });

  const multiple = resolveCropSeason({
    _id: "crop-multiple",
    seasons: ["May to July", "Summer"],
  });
  assert.deepEqual(multiple, {
    state: "CHANGE",
    beforeSeason: null,
    beforeSeasons: ["May to July", "Summer"],
    after: "May to July, Summer",
    reason: "JOIN_LEGACY_SEASONS",
  });

  assert.deepEqual(resolveCropSeason({ _id: "crop-empty", seasons: [] }), {
    state: "UNCHANGED",
  });
  assert.deepEqual(resolveCropSeason({ _id: "crop-missing" }), {
    state: "UNCHANGED",
  });
});

test("season resolution requires manual review for conflicts, invalid types, and over-length values", () => {
  assert.deepEqual(
    resolveCropSeason({
      _id: "crop-conflict",
      season: "May to July",
      seasons: ["June to August"],
    }),
    { state: "INVALID", reason: "CONFLICTING_SEASON_VALUES" }
  );

  assert.deepEqual(resolveCropSeason({ _id: "crop-type", season: 123 }), {
    state: "INVALID",
    reason: "INVALID_SEASON_TYPE",
  });

  assert.deepEqual(
    resolveCropSeason({ _id: "crop-long", season: "x".repeat(101) }),
    { state: "INVALID", reason: "SEASON_EXCEEDS_100_CHARACTERS" }
  );

  assert.deepEqual(
    resolveCropSeason({
      _id: "crop-legacy-scalar",
      seasons: "May to July",
    }),
    { state: "INVALID", reason: "INVALID_LEGACY_SEASONS_TYPE" }
  );

  assert.deepEqual(
    resolveCropSeason({
      _id: "crop-legacy-entry",
      seasons: ["May to July", 42],
    }),
    { state: "INVALID", reason: "INVALID_LEGACY_SEASON_ENTRY" }
  );

  assert.deepEqual(
    resolveCropSeason({
      _id: "crop-joined-long",
      seasons: ["a".repeat(60), "b".repeat(60)],
    }),
    { state: "INVALID", reason: "JOINED_SEASON_EXCEEDS_100_CHARACTERS" }
  );

  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [
        {
          _id: "crop-single",
          name: "Mango",
          category: "Fruit",
          seasons: ["May to July"],
        },
        {
          _id: "crop-multiple",
          name: "Lychee",
          category: "Fruit",
          seasons: ["May", "June"],
        },
        {
          _id: "crop-invalid",
          name: "Bad Season",
          category: "Fruit",
          season: 123,
        },
        {
          _id: "crop-conflict",
          name: "Conflict",
          category: "Fruit",
          season: "May to July",
          seasons: ["June to August"],
        },
      ],
    })
  );

  assert.deepEqual(
    report.proposedSeasonChanges.map((change) => ({
      cropId: change.cropId,
      after: change.after,
      reason: change.reason,
    })),
    [
      {
        cropId: "crop-single",
        after: { season: "May to July" },
        reason: "CONVERT_SINGLE_LEGACY_SEASON",
      },
      {
        cropId: "crop-multiple",
        after: { season: "May, June" },
        reason: "JOIN_LEGACY_SEASONS",
      },
    ]
  );
  assert.equal(report.summary.proposedSeasonChangeCount, 2);
  assert.equal(report.summary.invalidSeasonRecordCount, 2);
  assert.deepEqual(
    report.invalidSeasonRecords.map((record) => ({
      cropId: record.cropId,
      reason: record.reason,
    })),
    [
      { cropId: "crop-invalid", reason: "INVALID_SEASON_TYPE" },
      { cropId: "crop-conflict", reason: "CONFLICTING_SEASON_VALUES" },
    ]
  );
  assert.equal(report.readiness.status, "NEEDS_REVIEW");
});

test("season whitespace normalization and existing/legacy conflicts are fully reported", () => {
  assert.deepEqual(
    resolveCropSeason({
      _id: "crop-whitespace",
      season: "  May to July  ",
    }),
    {
      state: "CHANGE",
      beforeSeason: "  May to July  ",
      beforeSeasons: null,
      after: "May to July",
      reason: "NORMALIZE_SEASON_WHITESPACE",
    }
  );

  assert.deepEqual(
    resolveCropSeason({
      _id: "crop-whitespace-and-legacy",
      season: " May to July ",
      seasons: ["  May to July  "],
    }),
    {
      state: "CHANGE",
      beforeSeason: " May to July ",
      beforeSeasons: ["  May to July  "],
      after: "May to July",
      reason: "NORMALIZE_SEASON_WHITESPACE",
    }
  );

  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [
        {
          _id: "crop-whitespace",
          name: "Whitespace Season",
          category: "Fruit",
          season: "  May to July  ",
        },
        {
          _id: "crop-legacy-whitespace",
          name: "Legacy Whitespace",
          category: "Fruit",
          seasons: ["  May  ", " June "],
        },
        {
          _id: "crop-conflict",
          name: "Conflicting Season",
          category: "Fruit",
          season: " May to July ",
          seasons: ["June to August"],
        },
      ],
    })
  );

  assert.deepEqual(report.proposedSeasonChanges, [
    {
      cropId: "crop-whitespace",
      cropName: "Whitespace Season",
      before: {
        season: "  May to July  ",
        seasons: null,
      },
      after: {
        season: "May to July",
      },
      reason: "NORMALIZE_SEASON_WHITESPACE",
    },
    {
      cropId: "crop-legacy-whitespace",
      cropName: "Legacy Whitespace",
      before: {
        season: null,
        seasons: ["  May  ", " June "],
      },
      after: {
        season: "May, June",
      },
      reason: "JOIN_LEGACY_SEASONS",
    },
  ]);
  assert.deepEqual(report.invalidSeasonRecords, [
    {
      cropId: "crop-conflict",
      cropName: "Conflicting Season",
      season: " May to July ",
      seasons: ["June to August"],
      reason: "CONFLICTING_SEASON_VALUES",
    },
  ]);
  assert.equal(report.summary.proposedSeasonChangeCount, 2);
  assert.equal(report.summary.invalidSeasonRecordCount, 1);
  assert.equal(report.readiness.status, "NEEDS_REVIEW");
});

test("batch analysis reports mismatches, dangling references, invalid refs, and manual crop blocks", () => {
  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [
        { _id: CROP_A_ID, name: "Mango", category: "Fruits" },
        { _id: CROP_B_ID, name: "Rice", category: "Rice & Grain" },
        { _id: CROP_C_ID, name: "Flowers", category: "Flowers" },
      ],
      batches: [
        {
          _id: "batch-1",
          cropId: CROP_A_ID,
          cropName: "Mango",
          category: "Fruits",
          status: "delivered",
          operatorEmail: "private@example.com",
          operatorName: "Private Farmer",
          farmName: "Private Farm",
        },
        {
          _id: "batch-2",
          cropId: CROP_B_ID,
          cropName: "Rice",
          category: "Rice & Grain",
          status: "open",
        },
        {
          _id: "batch-3",
          cropId: MISSING_CROP_ID,
          cropName: "Ghost",
          category: "Fruit",
          status: "open",
        },
        {
          _id: "batch-4",
          cropId: null,
          cropName: "Invalid Ref",
          category: "Fruit",
          status: "cancelled",
        },
        {
          _id: "batch-5",
          cropId: CROP_C_ID,
          cropName: "Flowers",
          category: "Flowers",
          status: "open",
        },
      ],
    })
  );

  assert.deepEqual(report.batchCategoryMismatches, [
    {
      batchId: "batch-1",
      cropId: CROP_A_ID,
      cropName: "Mango",
      cropCategory: "Fruit",
      batchStatus: "delivered",
      before: "Fruits",
      after: "Fruit",
      recommendedAction: "SYNC_BATCH_CATEGORY_FROM_CROP",
      note: "Recommended for all linked batches; cropName is not changed by migration.",
    },
  ]);
  assert.deepEqual(report.danglingBatchReferences, [
    {
      batchId: "batch-3",
      cropId: MISSING_CROP_ID,
      batchStatus: "open",
      category: "Fruit",
      reason: "CROP_NOT_FOUND",
    },
  ]);
  assert.deepEqual(report.invalidBatchCropReferences, [
    {
      batchId: "batch-4",
      cropId: null,
      batchStatus: "cancelled",
      category: "Fruit",
      reason: "MISSING_CROP_REFERENCE",
    },
  ]);
  assert.deepEqual(
    report.batchesAwaitingCropCategoryResolution.map((entry) => ({
      batchId: entry.batchId,
      cropId: entry.cropId,
      reason: entry.reason,
    })),
    [
      {
        batchId: "batch-5",
        cropId: CROP_C_ID,
        reason: "CROP_CATEGORY_REQUIRES_MANUAL_REVIEW",
      },
    ]
  );
  assert.equal(report.summary.totalBatches, 5);
  assert.equal(report.summary.batchCategoryMismatchCount, 1);
  assert.equal(report.summary.danglingBatchReferenceCount, 1);
  assert.equal(report.summary.invalidBatchCropReferenceCount, 1);
  assert.equal(
    report.summary.batchesAwaitingCropCategoryResolutionCount,
    1
  );

  const serialized = serializeDryRunReport(report);
  assert.equal(serialized.includes("private@example.com"), false);
  assert.equal(serialized.includes("Private Farmer"), false);
  assert.equal(serialized.includes("Private Farm"), false);
});

test("malformed batch references are distinct from valid ObjectId references", () => {
  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [{ _id: CROP_A_ID, name: "Mango", category: "Fruit" }],
      batches: [
        {
          _id: "batch-uppercase-object-id",
          cropId: CROP_A_ID.toUpperCase(),
          category: "Fruit",
          status: "open",
        },
        {
          _id: "batch-object-id-instance",
          cropId: { toHexString: () => CROP_A_ID },
          category: "Fruit",
          status: "open",
        },
        {
          _id: "batch-dangling-object-id",
          cropId: MISSING_CROP_ID,
          category: "Fruit",
          status: "open",
        },
        {
          _id: "batch-malformed-string",
          cropId: "not-an-object-id",
          category: "Fruit",
          status: "open",
        },
        {
          _id: "batch-malformed-number",
          cropId: 12345,
          category: "Fruit",
          status: "open",
        },
        {
          _id: "batch-missing-null",
          cropId: null,
          category: "Fruit",
          status: "open",
        },
        {
          _id: "batch-missing-whitespace",
          cropId: "   ",
          category: "Fruit",
          status: "open",
        },
      ],
    })
  );

  assert.deepEqual(report.danglingBatchReferences, [
    {
      batchId: "batch-dangling-object-id",
      cropId: MISSING_CROP_ID,
      batchStatus: "open",
      category: "Fruit",
      reason: "CROP_NOT_FOUND",
    },
  ]);
  assert.deepEqual(report.invalidBatchCropReferences, [
    {
      batchId: "batch-malformed-string",
      cropId: "not-an-object-id",
      batchStatus: "open",
      category: "Fruit",
      reason: "MALFORMED_CROP_REFERENCE",
    },
    {
      batchId: "batch-malformed-number",
      cropId: 12345,
      batchStatus: "open",
      category: "Fruit",
      reason: "MALFORMED_CROP_REFERENCE",
    },
    {
      batchId: "batch-missing-null",
      cropId: null,
      batchStatus: "open",
      category: "Fruit",
      reason: "MISSING_CROP_REFERENCE",
    },
    {
      batchId: "batch-missing-whitespace",
      cropId: "   ",
      batchStatus: "open",
      category: "Fruit",
      reason: "MISSING_CROP_REFERENCE",
    },
  ]);
  assert.equal(report.summary.danglingBatchReferenceCount, 1);
  assert.equal(report.summary.invalidBatchCropReferenceCount, 4);
  assert.equal(report.summary.batchCategoryMismatchCount, 0);
  assert.equal(report.summary.batchesAwaitingCropCategoryResolutionCount, 0);
  assert.equal(report.readiness.status, "NEEDS_REVIEW");
});

test("duplicate normalized crop names and index checks are reported", () => {
  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [
        { _id: "crop-1", name: "Himsagar Mango", category: "Fruit" },
        { _id: "crop-2", name: "  himsagar   mango ", category: "Fruit" },
        { _id: "crop-3", name: "Rice", category: "Rice & Grain" },
      ],
      cropIndexes: [
        { name: "name_1", key: { name: 1 }, unique: true },
        { name: "slug_1", key: { slug: 1 }, unique: true },
        { name: "originDistricts_1", key: { originDistricts: 1 } },
        { name: "seasons_1", key: { seasons: 1 } },
      ],
      batchIndexes: [{ name: "cropId_1", key: { cropId: 1 } }],
    })
  );

  assert.deepEqual(report.duplicateNormalizedCropNames, [
    {
      normalizedName: "himsagar mango",
      crops: [
        { cropId: "crop-1", name: "Himsagar Mango" },
        { cropId: "crop-2", name: "  himsagar   mango " },
      ],
    },
  ]);
  assert.equal(report.summary.duplicateNormalizedNameGroupCount, 1);
  assert.equal(report.indexes.checks.cropsNameUniqueIndexPresent, true);
  assert.deepEqual(report.indexes.checks.cropsNameUniqueIndexNames, ["name_1"]);
  assert.equal(report.indexes.checks.legacySlugIndexPresent, true);
  assert.deepEqual(report.indexes.checks.legacySlugIndexNames, ["slug_1"]);
  assert.deepEqual(report.indexes.checks.obsoleteLegacyCropIndexNames, [
    "originDistricts_1",
    "seasons_1",
    "slug_1",
  ]);
  assert.equal(report.indexes.checks.batchesCropIdIndexPresent, true);
  assert.equal(report.readiness.status, "NEEDS_REVIEW");
  assert.match(
    report.readiness.reasons.join(" "),
    /Obsolete legacy slug index/i
  );
  assert.match(report.readiness.warnings.join(" "), /originDistricts_1/);
});

test("readiness is READY when there are no blockers", () => {
  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [{ _id: READY_CROP_ID, name: "Mango", category: "Fruit" }],
      batches: [
        {
          _id: "batch-1",
          cropId: READY_CROP_ID,
          category: "Fruit",
          status: "open",
        },
      ],
    }),
    { generatedAt: "2026-01-01T00:00:00.000Z" }
  );

  assert.equal(report.readiness.status, "READY");
  assert.deepEqual(report.readiness.reasons, []);
  assert.deepEqual(report.readiness.warnings, []);
  assert.equal(report.summary.totalCrops, 1);
  assert.equal(report.summary.totalBatches, 1);
  assert.equal(report.summary.proposedCategoryChangeCount, 0);
  assert.equal(report.summary.batchCategoryMismatchCount, 0);
});

test("readiness is NEEDS_REVIEW when linked batches have category mismatches", () => {
  const report = createCropMigrationDryRunReport(
    buildSnapshot({
      crops: [{ _id: READY_CROP_ID, name: "Mango", category: "Fruit" }],
      batches: [
        {
          _id: "batch-mismatch",
          cropId: READY_CROP_ID,
          category: "Vegetable",
          status: "delivered",
        },
      ],
    }),
    { generatedAt: "2026-01-01T00:00:00.000Z" }
  );

  assert.equal(report.readiness.status, "NEEDS_REVIEW");
  assert.equal(report.summary.batchCategoryMismatchCount, 1);
  assert.equal(report.batchCategoryMismatches.length, 1);
  assert.match(
    report.readiness.reasons.join(" "),
    /linked batch\(es\) have category mismatches/i
  );
});

test("CLI options support only output and help and protect sensitive paths", () => {
  assert.deepEqual(parseDryRunArguments([]), {
    outputPath: null,
    help: false,
  });
  assert.deepEqual(parseDryRunArguments(["--help"]), {
    outputPath: null,
    help: true,
  });
  assert.deepEqual(parseDryRunArguments(["--output", "report.json"]), {
    outputPath: "report.json",
    help: false,
  });
  assert.deepEqual(parseDryRunArguments(["--output=report.json"]), {
    outputPath: "report.json",
    help: false,
  });

  assert.throws(() => parseDryRunArguments(["--apply"]), /read-only/i);
  assert.throws(() => parseDryRunArguments(["--execute"]), /read-only/i);
  assert.throws(() => parseDryRunArguments(["--write"]), /read-only/i);
  assert.throws(() => parseDryRunArguments(["--output"]), /requires a file/i);
  assert.throws(
    () => parseDryRunArguments(["--output", "--help"]),
    /requires a file/i
  );

  assert.match(validateReportOutputPath("reports/dry-run.json"), /dry-run\.json$/);
  assert.throws(() => validateReportOutputPath(".env"), /protected/i);
  assert.throws(() => validateReportOutputPath(".env.local"), /protected/i);
  assert.throws(() => validateReportOutputPath("README.md"), /protected/i);
  assert.throws(() => validateReportOutputPath("REQUIREMENTS.md"), /protected/i);
  assert.throws(() => validateReportOutputPath("report.txt"), /\.json/i);

  assert.throws(
    () => readMongoConnectionUrl({}),
    /MONGODB_URL is required/i
  );
  assert.equal(
    readMongoConnectionUrl({
      MONGODB_URL: "mongodb://example.invalid/test",
    }),
    "mongodb://example.invalid/test"
  );
});

test("report output refuses to overwrite an existing file", async () => {
  const tempDirectory = await mkdtemp(
    path.join(tmpdir(), "krishihaat-crop-dry-run-")
  );

  try {
    const existingReportPath = path.join(tempDirectory, "existing-report.json");
    await writeFileToDisk(existingReportPath, "original report", "utf8");

    await assert.rejects(
      () => ensureReportOutputAvailable(existingReportPath),
      /already exists/i
    );
    await assert.rejects(
      () => writeReportFile(existingReportPath, '{"replacement":true}'),
      /already exists/i
    );
    assert.equal(
      await readFile(existingReportPath, "utf8"),
      "original report"
    );

    const newReportPath = path.join(tempDirectory, "nested", "new-report.json");
    await ensureReportOutputAvailable(newReportPath);
    await writeReportFile(newReportPath, '{"safe":true}');
    assert.equal(await readFile(newReportPath, "utf8"), '{"safe":true}\n');
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("dry-run script source contains no database write operations", async () => {
  const source = await readFile(
    new URL("../src/scripts/crop-migration-dry-run.ts", import.meta.url),
    "utf8"
  );

  const forbiddenPatterns = [
    /\bupdateOne\b/i,
    /\bupdateMany\b/i,
    /\bdeleteOne\b/i,
    /\bdeleteMany\b/i,
    /\binsertOne\b/i,
    /\binsertMany\b/i,
    /\breplaceOne\b/i,
    /\bbulkWrite\b/i,
    /\bfindOneAndUpdate\b/i,
    /\bfindOneAndDelete\b/i,
    /\bfindOneAndReplace\b/i,
    /\bdropIndex\b/i,
    /\bdropIndexes\b/i,
    /\bcreateIndex\b/i,
    /\bcreateIndexes\b/i,
    /\.save\s*\(/i,
    /\.rename\s*\(/i,
    /\.drop\s*\(/i,
    /\bwriteConcern\b/i,
  ];

  for (const pattern of forbiddenPatterns) {
    assert.doesNotMatch(
      source,
      pattern,
      `Unexpected database write pattern in dry-run script: ${pattern}`
    );
  }

  assert.match(source, /READ_ONLY_DRY_RUN/);
});
