import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  addHistoryItem,
  initDb,
  markJobDone,
  markJobFailed,
  pickNextQueuedJob
} from "../../api/src/db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..", "..");
const MD_DEMO_DIR = path.join(ROOT, "1.MDDEMO");
const GEN_DIR = path.join(ROOT, "api", "generated");
const GEN_CACHE_DIR = path.join(GEN_DIR, "cache");
const FACEFUSION_DIR = path.join(ROOT, "facefusion");
const CONDA_EXE = process.env.CONDA_EXE || "C:\\Users\\u0815\\miniconda3\\Scripts\\conda.exe";
const FFMPEG_BIN =
  process.env.FFMPEG_BIN ||
  "C:\\Users\\u0815\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.0.1-full_build\\bin";

if (!fs.existsSync(GEN_DIR)) fs.mkdirSync(GEN_DIR, { recursive: true });
if (!fs.existsSync(GEN_CACHE_DIR)) fs.mkdirSync(GEN_CACHE_DIR, { recursive: true });

function dataUrlToBuffer(dataUrl) {
  const raw = String(dataUrl || "");
  const match = raw.match(/^data:(.+?);base64,(.+)$/);
  if (!match) return null;
  return {
    mime: match[1] || "image/png",
    buffer: Buffer.from(match[2], "base64")
  };
}

function getCachedTargetPng(targetPath) {
  const stat = fs.statSync(targetPath);
  const keyRaw = `${targetPath}|${stat.mtimeMs}`;
  const key = crypto.createHash("sha256").update(keyRaw).digest("hex").slice(0, 32);
  return path.join(GEN_CACHE_DIR, `${key}.png`);
}

function runLocalFaceFusion({ selfieDataUrl, targetPath, outputPath }) {
  if (!fs.existsSync(CONDA_EXE)) {
    return Promise.resolve({ ok: false, reason: `找不到 conda：${CONDA_EXE}` });
  }
  if (!fs.existsSync(path.join(FACEFUSION_DIR, "facefusion.py"))) {
    return Promise.resolve({ ok: false, reason: `找不到 facefusion.py：${FACEFUSION_DIR}` });
  }

  const parsed = dataUrlToBuffer(selfieDataUrl);
  if (!parsed) return Promise.resolve({ ok: false, reason: "selfie 格式錯誤" });
  const ext = parsed.mime.includes("png") ? "png" : parsed.mime.includes("webp") ? "webp" : "jpg";
  const selfiePath = path.join(GEN_DIR, `selfie-${Date.now()}.${ext}`);
  fs.writeFileSync(selfiePath, parsed.buffer);

  const ps =
    `$env:Path = '${FFMPEG_BIN};' + $env:Path; ` +
    `& '${CONDA_EXE}' run -n facefusion python facefusion.py headless-run ` +
    `-s '${selfiePath}' -t '${targetPath}' -o '${outputPath}' ` +
    `--processors face_swapper --face-selector-mode one ` +
    `--face-swapper-model inswapper_128 --face-swapper-pixel-boost 512x512 ` +
    `--execution-providers cpu --output-image-quality 90`;

  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", ps], {
      cwd: FACEFUSION_DIR,
      timeout: 15 * 60 * 1000
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d || "");
    });
    child.stderr.on("data", (d) => {
      stderr += String(d || "");
    });

    child.on("error", (err) => {
      try {
        fs.unlinkSync(selfiePath);
      } catch {
      }
      resolve({ ok: false, reason: err.message });
    });

    child.on("close", (code) => {
      try {
        fs.unlinkSync(selfiePath);
      } catch {
      }
      if (code !== 0) {
        const detail = (stderr || stdout || "facefusion failed").slice(0, 500);
        resolve({ ok: false, reason: detail });
        return;
      }
      if (!fs.existsSync(outputPath)) {
        resolve({ ok: false, reason: "未產生輸出檔" });
        return;
      }
      resolve({ ok: true });
    });
  });
}

async function processJob(job) {
  const beforeImage = job.before_image;
  const targetPath = path.join(MD_DEMO_DIR, job.model_file_name);
  const targetPngPath = getCachedTargetPng(targetPath);
  if (!fs.existsSync(targetPngPath)) {
    await sharp(targetPath).png().toFile(targetPngPath);
  }

  const name = `tryon-${Date.now()}.png`;
  const outputPath = path.join(GEN_DIR, name);
  const local = await runLocalFaceFusion({
    selfieDataUrl: job.selfie_data_url,
    targetPath: targetPngPath,
    outputPath
  });

  if (local.ok) {
    const afterImage = `/generated/${name}`;
    await markJobDone(job.id, { afterImage, provider: "local-facefusion" });
    await addHistoryItem({
      createdAt: new Date().toISOString(),
      modelId: job.model_id,
      garmentId: job.garment_id,
      garmentImage: job.garment_image,
      beforeImage,
      afterImage,
      provider: "local-facefusion",
      recommendedSize: job.recommended_size
    });
    return;
  }

  await markJobFailed(job.id, `本機換臉失敗（${String(local.reason || "unknown").slice(0, 420)}）`);
  await addHistoryItem({
    createdAt: new Date().toISOString(),
    modelId: job.model_id,
    garmentId: job.garment_id,
    garmentImage: job.garment_image,
    beforeImage,
    afterImage: beforeImage,
    provider: "fallback",
    recommendedSize: job.recommended_size
  });
}

async function loop() {
  const job = await pickNextQueuedJob();
  if (!job) return;
  try {
    await processJob(job);
  } catch (err) {
    await markJobFailed(job.id, `worker exception: ${String(err.message || err)}`);
  }
}

await initDb();
console.log("Try-on worker started");
let workerBusy = false;
setInterval(() => {
  if (workerBusy) return;
  workerBusy = true;
  loop()
    .catch((err) => console.error("worker loop error", err.message))
    .finally(() => {
      workerBusy = false;
    });
}, 1200);
