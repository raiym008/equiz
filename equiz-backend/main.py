import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
import config
import storage
from database import run_safe_migrations
from routes import router

logger = logging.getLogger("equiz")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Сервер қосылған сайын ескі базаны өшірмей, жаңа бағандарды қауіпсіз тексереді
    run_safe_migrations()
    db_mode = "Neon PostgreSQL" if "postgresql" in config.DATABASE_URL else "SQLite"
    storage_mode = (
        f"Cloudflare R2 (bucket={config.R2_BUCKET_NAME}, endpoint=https://{config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com)"
        if storage.is_r2_configured()
        else "Local disk (/uploads fallback)"
    )
    print(f"[eQuiz Startup] DB: {db_mode} | Storage: {storage_mode}")
    logger.info("DB: %s | Storage: %s", db_mode, storage_mode)
    yield


app = FastAPI(
    title="eQuiz Backend API",
    version="2.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/uploads", StaticFiles(directory=config.UPLOAD_DIR), name="uploads")
app.include_router(router)


@app.get("/")
def root():
    return {"message": "eQuiz Backend v2.1 жұмыс істеп тұр!"}