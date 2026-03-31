import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTryonJob, getCatalogFromDb, getHistoryItems, getTryonJobById, initDb, syncCatalog } from "./db.js";
import { filterSameSeries, filterSameSeriesWithColor, inferColor, inferColorToken, normalizeProductKey } from "../../shared/catalog-rules.mjs";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const CATALOG_TTL_MS = 30000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..", "..");
const UI_DIR = path.join(ROOT, "ui");
const SHARED_DIR = path.join(ROOT, "shared");
const MD_DEMO_DIR = path.join(ROOT, "1.MDDEMO");
const BE_DEMO_DIR = path.join(ROOT, "2.BEDEMO");
const GENERATED_DIR = path.join(ROOT, "api", "generated");

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: "20mb" }));
app.use("/MDDEMO", express.static(MD_DEMO_DIR));
app.use("/BEDEMO", express.static(BE_DEMO_DIR));
app.use("/generated", express.static(GENERATED_DIR));
app.use("/shared", express.static(SHARED_DIR, {
  setHeaders(res) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
  }
}));
app.use("/", express.static(UI_DIR, {
  setHeaders(res) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
  }
}));

function loadLocalEnv() {
  const envPath = path.join(ROOT, "api", ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const [k, ...rest] = t.split("=");
    if (!process.env[k]) process.env[k] = rest.join("=");
  }
}

loadLocalEnv();

function isImage(name) {
  return /\.(png|jpg|jpeg|webp)$/i.test(name);
}

function listImages(dirPath) {
  return fs.existsSync(dirPath) ? fs.readdirSync(dirPath).filter(isImage).sort((a, b) => a.localeCompare(b, "zh-Hant")) : [];
}

const catalogCache = {
  stamp: 0,
  mdFiles: [],
  beFiles: [],
  models: [],
  garments: []
};

function sameFileList(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function getCatalog() {
  const now = Date.now();
  if (now - catalogCache.stamp < CATALOG_TTL_MS && (catalogCache.mdFiles.length || catalogCache.beFiles.length)) {
    return await getCatalogFromDb();
  }
  const mdFiles = listImages(MD_DEMO_DIR);
  const beFiles = listImages(BE_DEMO_DIR);
  const unchanged =
    sameFileList(mdFiles, catalogCache.mdFiles) &&
    sameFileList(beFiles, catalogCache.beFiles) &&
    (catalogCache.mdFiles.length || catalogCache.beFiles.length);

  if (unchanged) {
    catalogCache.stamp = now;
    return await getCatalogFromDb();
  }

  const models = deriveModels(mdFiles);
  const garments = deriveGarments(beFiles);
  catalogCache.stamp = now;
  catalogCache.mdFiles = mdFiles;
  catalogCache.beFiles = beFiles;
  catalogCache.models = models;
  catalogCache.garments = garments;
  await syncCatalog(models, garments);
  return await getCatalogFromDb();
}

function deriveModels(files) {
  return files.map((f, i) => {
    const base = path.parse(f).name;
    const m = base.match(/^(.*?)(?:\(實際穿\))?(\d{3})[._-]?(\d{2})$/);
    const name = m ? m[1] : base;
    const height = m ? Number(m[2]) : 160;
    const weight = m ? Number(m[3]) : 50;
    const baseSize = m ? `${m[2]}.${m[3]}` : "160.50";
    return {
      id: `MD${i + 1}`,
      name,
      imageUrl: `/MDDEMO/${encodeURIComponent(f)}`,
      fileName: f,
      height,
      weight,
      chest: "未知",
      baseSize,
      productKey: normalizeProductKey(name),
      color: inferColor(f)
    };
  });
}

function deriveGarments(files) {
  return files.map((f, i) => ({
    id: `G${i + 1}`,
    name: path.parse(f).name,
    imageUrl: `/BEDEMO/${encodeURIComponent(f)}`,
    fileName: f,
    style: "商品",
    color: inferColor(f),
    productKey: normalizeProductKey(path.parse(f).name)
  }));
}

function calcSize(height, weight, bustType) {
  const adjust = {
    "極度脂肪型": 0.8,
    "偏脂肪混合型": 0.4,
    "偏乳腺混合型": 0,
    "極度乳腺型": -0.35
  };
  const fitScore = (height - 150) * 0.26 + (weight - 45) * 0.48 + (adjust[bustType] || 0);
  let size = "S";
  if (fitScore >= 16) size = "XL";
  else if (fitScore >= 12) size = "L";
  else if (fitScore >= 8) size = "M";
  else if (fitScore < 5.5) size = "XS";
  return { size, fitScore: Math.round(fitScore * 10) / 10 };
}

app.get("/api/bootstrap", async (req, res) => {
  const { models, garments } = await getCatalog();
  res.json({
    models,
    garments
  });
});

app.post("/api/recommend", async (req, res) => {
  const height = Number(req.body?.height || 160);
  const weight = Number(req.body?.weight || 50);
  const bustType = String(req.body?.bustType || "偏乳腺混合型");
  const { models, garments } = await getCatalog();
  const garmentId = String(req.body?.garmentId || "");
  const garment = garments.find((g) => g.id === garmentId) || null;
  const colorToken = garment ? inferColorToken(garment.fileName) : "";
  const productMatched = garment ? filterSameSeries(models, garment) : models;
  const colorMatched = garment ? filterSameSeriesWithColor(productMatched, garment) : models;
  const candidates = garment ? colorMatched : models;
  const { size, fitScore } = calcSize(height, weight, bustType);

  const rankedModels = candidates
    .map((m) => ({
      ...m,
      dist: Math.abs(m.height - height) * 0.55 + Math.abs(m.weight - weight) * 0.9 + (m.chest === bustType ? 0 : 6)
    }))
    .sort((a, b) => a.dist - b.dist);

  return res.json({
    recommendedSize: size,
    fitScore,
    rankedModels,
    candidateCount: candidates.length,
    matchedByProduct: Boolean(garment && productMatched.length),
    matchedByColor: Boolean(garment && colorMatched.length)
  });
});

app.post("/api/tryon", async (req, res) => {
  try {
    const { models, garments } = await getCatalog();

    const requestedModelFileName = String(req.body?.modelFileName || "");
    const requestedGarmentFileName = String(req.body?.garmentFileName || "");
    const requestedModelId = String(req.body?.modelId || "");
    const requestedGarmentId = String(req.body?.garmentId || "");

    const model = models.find((m) =>
      (requestedModelFileName && m.fileName === requestedModelFileName) ||
      (requestedModelId && m.id === requestedModelId)
    ) || null;
    const garment = garments.find((g) =>
      (requestedGarmentFileName && g.fileName === requestedGarmentFileName) ||
      (requestedGarmentId && g.id === requestedGarmentId)
    ) || null;

    if (!model || !garment) {
      return res.status(400).json({ ok: false, error: "找不到模特或服飾圖。" });
    }

    if (!req.body?.selfieDataUrl) {
      return res.status(400).json({ ok: false, error: "請先上傳自拍照再進行 AI 試穿。" });
    }

    const beforeImage = model.imageUrl;
    const job = await createTryonJob({
      modelId: model.id,
      modelFileName: model.fileName,
      garmentId: garment.id,
      garmentImage: garment.imageUrl,
      beforeImage,
      recommendedSize: req.body?.recommendedSize || "M",
      selfieDataUrl: req.body?.selfieDataUrl
    });
    return res.json({
      ok: true,
      jobId: job.id,
      status: job.status,
      beforeImage: job.beforeImage,
      selectedModelId: model.id,
      selectedModelFileName: model.fileName,
      selectedModelName: model.name,
      selectedGarmentId: garment.id,
      selectedGarmentFileName: garment.fileName,
      selectedGarmentName: garment.name
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/tryon/:jobId", async (req, res) => {
  const jobId = Number(req.params.jobId);
  if (!Number.isFinite(jobId) || jobId <= 0) {
    return res.status(400).json({ ok: false, error: "invalid job id" });
  }

  const job = await getTryonJobById(jobId);
  if (!job) return res.status(404).json({ ok: false, error: "job not found" });

  return res.json({
    ok: true,
    id: job.id,
    status: job.status,
    selectedModelId: job.selectedModelId,
    selectedModelFileName: job.selectedModelFileName,
    selectedGarmentId: job.selectedGarmentId,
    beforeImage: job.beforeImage,
    afterImage: job.afterImage || job.beforeImage,
    provider: job.provider || (job.status === "failed" ? "fallback" : null),
    warning: job.status === "failed" ? (job.errorMessage || "本機換臉失敗") : null
  });
});

app.get("/api/history", async (req, res) => {
  res.json({ items: await getHistoryItems() });
});

initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`Try-on API running on http://localhost:${PORT}`);
  });
}).catch((err) => {
  console.error("DB init failed:", err?.message || String(err));
  process.exit(1);
});
