import os


def _load_env_file() -> None:
    env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    if not os.path.isfile(env_path):
        return
    with open(env_path, encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


_load_env_file()

DATA_DIR = os.getenv("DATA_DIR", "data")
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    f"sqlite:///{os.path.join(DATA_DIR, 'equiz.db')}",
)
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+psycopg2://", 1)
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+psycopg2://", 1)

IMAGE_DIR = os.path.join(UPLOAD_DIR, "images")
os.makedirs(IMAGE_DIR, exist_ok=True)

# Cloudflare R2 (S3-compatible)
R2_ACCOUNT_ID = os.getenv("R2_ACCOUNT_ID", "").strip()
R2_ACCESS_KEY_ID = os.getenv("R2_ACCESS_KEY_ID", "").strip()
R2_SECRET_ACCESS_KEY = os.getenv("R2_SECRET_ACCESS_KEY", "").strip()
R2_BUCKET_NAME = os.getenv("R2_BUCKET_NAME", "").strip()
R2_PUBLIC_URL = os.getenv("R2_PUBLIC_URL", "").strip().rstrip("/")

# Қауіпсіздік және шектеулер
IS_PRODUCTION = os.getenv("IS_PRODUCTION", "false").strip().lower() == "true"

_raw_allowed_origins = os.getenv("ALLOWED_ORIGINS", "")
ALLOWED_ORIGINS: list[str] = [
    origin.strip().rstrip("/")
    for origin in _raw_allowed_origins.split(",")
    if origin.strip()
]
if not ALLOWED_ORIGINS and not IS_PRODUCTION:
    ALLOWED_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]

EXPOSE_LOCAL_UPLOADS = os.getenv("EXPOSE_LOCAL_UPLOADS", "false").strip().lower() == "true"
STORE_RAW_DOCX = os.getenv("STORE_RAW_DOCX", "false").strip().lower() == "true"

SECRET_KEY = os.getenv("SECRET_KEY", "change-this-secret-key-in-production").strip()
# Егер бос болса — локалды режимде (IS_PRODUCTION=false) ғана әкімші панель ашық тұрады;
# Production-да ADMIN_API_KEY бос болса fail-closed (503) қайтарады, орнатылса X-Admin-Key талап етеді
ADMIN_API_KEY = os.getenv("ADMIN_API_KEY", "").strip()

if IS_PRODUCTION and (
    not SECRET_KEY or SECRET_KEY == "change-this-secret-key-in-production"
):
    raise RuntimeError(
        "IS_PRODUCTION=true режимінде қауіпсіз SECRET_KEY орнатылуы міндетті!"
    )

MAX_UPLOAD_SIZE_MB = float(os.getenv("MAX_UPLOAD_SIZE_MB", "0.5"))
MAX_DOCX_SIZE_BYTES = 512 * 1024  # 0.5 MB strict cap
MAX_IMAGE_R2_BYTES = 512 * 1024  # 0.5 MB strict cap on R2 image objects
MAX_RAW_IMAGE_INPUT_BYTES = 5 * 1024 * 1024  # 5 MB raw upload input before WEBP compression
SUBMIT_GRACE_SECONDS = int(os.getenv("SUBMIT_GRACE_SECONDS", "15"))
