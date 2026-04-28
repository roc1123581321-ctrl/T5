import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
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
const BE_DEMO_DIR = path.join(ROOT, "2.BEDEMO");
const GEN_DIR = path.join(ROOT, "api", "generated");
const IDM_VTON_DIR = path.join(ROOT, "idm-vton");
const IDM_VTON_WRAPPER = path.join(IDM_VTON_DIR, "omo_run_tryon.py");
const CONDA_EXE = process.env.CONDA_EXE || "C:\\Users\\u0815\\miniconda3\\Scripts\\conda.exe";
const IDM_VTON_ENV = process.env.IDM_VTON_ENV || "idm";
const IDM_VTON_MODEL_SOURCE = process.env.IDM_VTON_MODEL_SOURCE || "yisol/IDM-VTON";

if (!fs.existsSync(GEN_DIR)) fs.mkdirSync(GEN_DIR, { recursive: true });

function dataUrlToBuffer(dataUrl) {
  const raw = String(dataUrl || "");
  const match = raw.match(/^data:(.+?);base64,(.+)$/);
  if (!match) return null;
  return {
    mime: match[1] || "image/png",
    buffer: Buffer.from(match[2], "base64")
  };
}

function getGarmentFileName(garmentImageUrl) {
  const raw = String(garmentImageUrl || "").split("?")[0];
  return path.basename(decodeURIComponent(raw));
}

function runLocalIdmVton({ selfieDataUrl, garmentPath, garmentDescription, outputPath }) {
  if (!fs.existsSync(CONDA_EXE)) {
    return Promise.resolve({ ok: false, reason: `找不到 conda：${CONDA_EXE}` });
  }
  if (!fs.existsSync(IDM_VTON_WRAPPER)) {
    return Promise.resolve({ ok: false, reason: `找不到 IDM-VTON wrapper：${IDM_VTON_WRAPPER}` });
  }
  if (!fs.existsSync(garmentPath)) {
    return Promise.resolve({ ok: false, reason: `找不到商品圖：${garmentPath}` });
  }

  const parsed = dataUrlToBuffer(selfieDataUrl);
  if (!parsed) return Promise.resolve({ ok: false, reason: "selfie 格式錯誤" });
  const ext = parsed.mime.includes("png") ? "png" : parsed.mime.includes("webp") ? "webp" : "jpg";
  const selfiePath = path.join(GEN_DIR, `selfie-${Date.now()}.${ext}`);
  fs.writeFileSync(selfiePath, parsed.buffer);

  const escapedDescription = String(garmentDescription || "upper body garment").replace(/'/g, "''");
  const escapedModelSource = String(IDM_VTON_MODEL_SOURCE).replace(/'/g, "''");
  const ps =
    `& '${CONDA_EXE}' run -n '${IDM_VTON_ENV}' python '${IDM_VTON_WRAPPER}' ` +
    `--person-image '${selfiePath}' ` +
    `--garment-image '${garmentPath}' ` +
    `--garment-description '${escapedDescription}' ` +
    `--output-image '${outputPath}' ` +
    `--model-source '${escapedModelSource}'`;

  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", ps], {
      cwd: IDM_VTON_DIR,
      timeout: 20 * 60 * 1000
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
        const detail = (stderr || stdout || "idm-vton failed").slice(0, 800);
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
  const garmentFileName = getGarmentFileName(job.garment_image);
  const garmentPath = path.join(BE_DEMO_DIR, garmentFileName);
  const garmentDescription = path.parse(garmentFileName).name.replace(/[_-]+/g, " ");

  const name = `tryon-${Date.now()}.png`;
  const outputPath = path.join(GEN_DIR, name);
  const local = await runLocalIdmVton({
    selfieDataUrl: job.selfie_data_url,
    garmentPath,
    garmentDescription,
    outputPath
  });

  if (local.ok) {
    const afterImage = `/generated/${name}`;
    await markJobDone(job.id, { afterImage, provider: "local-idm-vton" });
    await addHistoryItem({
      createdAt: new Date().toISOString(),
      modelId: job.model_id,
      garmentId: job.garment_id,
      garmentImage: job.garment_image,
      beforeImage,
      afterImage,
      provider: "local-idm-vton",
      recommendedSize: job.recommended_size
    });
    return;
  }

  await markJobFailed(job.id, `本機換衣失敗（${String(local.reason || "unknown").slice(0, 420)}）`);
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
