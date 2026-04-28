# T3 Cloud Deployment (UI + API + Worker + PostgreSQL)

## Architecture
- `ui`: static web (Nginx)
- `api`: Node.js REST API (job queue entry, catalog, recommend, history)
- `worker`: Node.js background worker (consumes queued jobs and runs local IDM-VTON)
- `postgresql`: persistent data store

## Environment Variables

### API (`T3/api/.env`)
- `PORT=3000`
- `DATABASE_URL=postgresql://<user>:<password>@<host>:5432/<db>`
- `PGSSL=true|false`
- `CONDA_EXE=<path to conda.exe>`
- `FFMPEG_BIN=<path to ffmpeg bin>`

### Worker (`T3/worker/.env`)
- `DATABASE_URL=postgresql://<user>:<password>@<host>:5432/<db>`
- `PGSSL=true|false`
- `CONDA_EXE=<path to conda.exe>`
- `FFMPEG_BIN=<path to ffmpeg bin>`

### UI runtime (`T3/ui/config.js`)
- `window.__API_BASE__ = "https://<your-api-domain>";`

## Local bring-up (with Docker Compose)
```bash
docker compose up --build
```

Services:
- UI: `http://localhost:8180`
- API: `http://localhost:3100`
- PostgreSQL: `localhost:5432`

## Production split deployment suggestion
1. Deploy `ui` container to static/web hosting.
2. Deploy `api` container to app service.
3. Deploy `worker` container to compute node (with IDM-VTON runtime, checkpoints, and required model files).
4. Use managed PostgreSQL (Neon/Supabase/RDS).
5. Set `ui/config.js` `window.__API_BASE__` to API public URL.

## API flow (job-based)
- `POST /api/tryon` -> enqueue job, returns `jobId`
- `GET /api/tryon/:jobId` -> poll status (`queued|processing|completed|failed`)
- `GET /api/history` -> reads recent records from PostgreSQL
