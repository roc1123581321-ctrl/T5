import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/tryon";

export const pool = new Pool({
  connectionString,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined
});

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      image_url TEXT NOT NULL,
      file_name TEXT NOT NULL UNIQUE,
      height INTEGER NOT NULL,
      weight INTEGER NOT NULL,
      chest TEXT NOT NULL,
      base_size TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '未標示',
      product_key TEXT NOT NULL
    );

    ALTER TABLE models ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '未標示';

    CREATE TABLE IF NOT EXISTS garments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      image_url TEXT NOT NULL,
      file_name TEXT NOT NULL UNIQUE,
      style TEXT NOT NULL,
      color TEXT NOT NULL,
      product_key TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tryon_jobs (
      id BIGSERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status TEXT NOT NULL,
      model_id TEXT NOT NULL,
      model_file_name TEXT NOT NULL,
      garment_id TEXT NOT NULL,
      garment_image TEXT NOT NULL,
      before_image TEXT NOT NULL,
      recommended_size TEXT NOT NULL,
      selfie_data_url TEXT NOT NULL,
      after_image TEXT,
      provider TEXT,
      error_message TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tryon_jobs_status_created ON tryon_jobs(status, created_at);

    CREATE TABLE IF NOT EXISTS tryon_history (
      id BIGSERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL,
      model_id TEXT NOT NULL,
      garment_id TEXT NOT NULL,
      garment_image TEXT NOT NULL,
      before_image TEXT NOT NULL,
      after_image TEXT NOT NULL,
      provider TEXT NOT NULL,
      recommended_size TEXT NOT NULL
    );
  `);
}

export async function syncCatalog(models, garments) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    for (const m of models) {
      await client.query(
        `INSERT INTO models (id, name, image_url, file_name, height, weight, chest, base_size, color, product_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (file_name) DO UPDATE
         SET id = EXCLUDED.id,
             name = EXCLUDED.name,
             image_url = EXCLUDED.image_url,
             height = EXCLUDED.height,
             weight = EXCLUDED.weight,
             chest = EXCLUDED.chest,
             base_size = EXCLUDED.base_size,
             color = EXCLUDED.color,
             product_key = EXCLUDED.product_key`,
        [m.id, m.name, m.imageUrl, m.fileName, m.height, m.weight, m.chest, m.baseSize, m.color || "未標示", m.productKey]
      );
    }

    for (const g of garments) {
      await client.query(
        `INSERT INTO garments (id, name, image_url, file_name, style, color, product_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (file_name) DO UPDATE
         SET id = EXCLUDED.id,
             name = EXCLUDED.name,
             image_url = EXCLUDED.image_url,
             style = EXCLUDED.style,
             color = EXCLUDED.color,
             product_key = EXCLUDED.product_key`,
        [g.id, g.name, g.imageUrl, g.fileName, g.style, g.color, g.productKey]
      );
    }

    const modelFileNames = models.map((m) => m.fileName);
    const garmentFileNames = garments.map((g) => g.fileName);

    if (modelFileNames.length) {
      await client.query(`DELETE FROM models WHERE file_name <> ALL($1::text[])`, [modelFileNames]);
    } else {
      await client.query("DELETE FROM models");
    }

    if (garmentFileNames.length) {
      await client.query(`DELETE FROM garments WHERE file_name <> ALL($1::text[])`, [garmentFileNames]);
    } else {
      await client.query("DELETE FROM garments");
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getCatalogFromDb() {
  const models = await pool.query(
    `SELECT id, name, image_url AS "imageUrl", file_name AS "fileName", height, weight, chest, base_size AS "baseSize", color, product_key AS "productKey"
     FROM models
     ORDER BY SUBSTRING(id FROM 3)::INT`
  );
  const garments = await pool.query(
    `SELECT id, name, image_url AS "imageUrl", file_name AS "fileName", style, color, product_key AS "productKey"
     FROM garments
     ORDER BY SUBSTRING(id FROM 2)::INT`
  );
  return { models: models.rows, garments: garments.rows };
}

export async function createTryonJob(item) {
  const r = await pool.query(
    `INSERT INTO tryon_jobs (status, model_id, model_file_name, garment_id, garment_image, before_image, recommended_size, selfie_data_url)
     VALUES ('queued',$1,$2,$3,$4,$5,$6,$7)
     RETURNING id, status, before_image AS "beforeImage"`,
    [item.modelId, item.modelFileName, item.garmentId, item.garmentImage, item.beforeImage, item.recommendedSize, item.selfieDataUrl]
  );
  return r.rows[0];
}

export async function getTryonJobById(id) {
  const r = await pool.query(
    `SELECT id, status, model_id AS "selectedModelId", model_file_name AS "selectedModelFileName",
            garment_id AS "selectedGarmentId", before_image AS "beforeImage", after_image AS "afterImage",
            provider, error_message AS "errorMessage"
      FROM tryon_jobs WHERE id = $1`,
    [id]
  );
  return r.rows[0] || null;
}

export async function pickNextQueuedJob() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(
      `SELECT * FROM tryon_jobs
       WHERE status = 'queued'
       ORDER BY created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1`
    );
    if (!r.rows.length) {
      await client.query("COMMIT");
      return null;
    }

    const job = r.rows[0];
    await client.query(
      `UPDATE tryon_jobs SET status = 'processing', updated_at = NOW() WHERE id = $1`,
      [job.id]
    );
    await client.query("COMMIT");
    return job;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function markJobDone(id, result) {
  await pool.query(
    `UPDATE tryon_jobs
     SET status = 'completed', after_image = $2, provider = $3, error_message = NULL, updated_at = NOW()
     WHERE id = $1`,
    [id, result.afterImage, result.provider]
  );
}

export async function markJobFailed(id, message) {
  await pool.query(
    `UPDATE tryon_jobs
     SET status = 'failed', error_message = $2, updated_at = NOW()
     WHERE id = $1`,
    [id, message]
  );
}

export async function addHistoryItem(item) {
  await pool.query(
    `INSERT INTO tryon_history (created_at, model_id, garment_id, garment_image, before_image, after_image, provider, recommended_size)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      item.createdAt,
      item.modelId,
      item.garmentId,
      item.garmentImage,
      item.beforeImage,
      item.afterImage,
      item.provider,
      item.recommendedSize
    ]
  );

  await pool.query(
    `DELETE FROM tryon_history
     WHERE id NOT IN (SELECT id FROM tryon_history ORDER BY id DESC LIMIT 100)`
  );

  await pool.query(
    `DELETE FROM tryon_history
     WHERE created_at < NOW() - INTERVAL '30 days'`
  );
}

export async function getHistoryItems() {
  const r = await pool.query(
    `SELECT id, created_at AS "createdAt", model_id AS "modelId", garment_id AS "garmentId", garment_image AS "garmentImage",
            before_image AS "beforeImage", after_image AS "afterImage", provider, recommended_size AS "recommendedSize"
     FROM tryon_history
     ORDER BY id DESC
     LIMIT 100`
  );
  return r.rows;
}
