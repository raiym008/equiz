import io
import os
from PIL import Image
import config

MAX_R2_OBJECT_BYTES = config.MAX_IMAGE_R2_BYTES  # 512 * 1024 (0.5 MB)
TARGET_WEBP_BYTES = 500 * 1024  # <= 500 KB compressed WEBP target


def is_r2_configured() -> bool:
    return bool(
        config.R2_ACCOUNT_ID
        and config.R2_ACCESS_KEY_ID
        and config.R2_SECRET_ACCESS_KEY
        and config.R2_BUCKET_NAME
        and config.R2_PUBLIC_URL
    )


def _get_r2_client():
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=f"https://{config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com",
        aws_access_key_id=config.R2_ACCESS_KEY_ID,
        aws_secret_access_key=config.R2_SECRET_ACCESS_KEY,
        config=Config(signature_version="s3v4"),
        region_name="auto",
    )


def compress_image_to_webp(
    raw_bytes: bytes,
    max_dim: int = 1000,
    target_max_bytes: int = TARGET_WEBP_BYTES,
) -> bytes:
    """
    PNG, JPEG, BMP, TIFF, GIF, WEBP және Windows WMF/EMF (растеризация мүмкін болса)
    суреттерін макс. 1000px өлшеміне дейін кішірейтіп, WEBP форматына (сапасы 82 -> 40)
    сығымдайды (<= 500 КБ / 0.5 МБ).
    """
    with Image.open(io.BytesIO(raw_bytes)) as opened:
        if getattr(opened, "is_animated", False):
            opened.seek(0)
        opened.load()

        if opened.mode in ("RGBA", "LA") or (
            opened.mode == "P" and "transparency" in opened.info
        ):
            img = opened.convert("RGBA")
        else:
            img = opened.convert("RGB")

    if max(img.width, img.height) > max_dim:
        img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)

    data = b""
    for quality in (82, 74, 66, 58, 50, 40):
        out_buf = io.BytesIO()
        img.save(out_buf, format="WEBP", quality=quality, method=4)
        data = out_buf.getvalue()
        if len(data) <= target_max_bytes:
            return data

    if len(data) <= MAX_R2_OBJECT_BYTES:
        return data

    raise ValueError("Сурет көлемі сығымдаудан кейін де 0.5 МБ-тан асып кетті")


def upload_bytes(data: bytes, key: str, content_type: str) -> str:
    if len(data) > MAX_R2_OBJECT_BYTES:
        raise ValueError("Файл көлемі 0.5 МБ-тан аспауы керек")

    clean_key = key.lstrip("/")
    if not is_r2_configured():
        local_path = os.path.join(config.UPLOAD_DIR, clean_key)
        os.makedirs(os.path.dirname(local_path), exist_ok=True)
        with open(local_path, "wb") as f:
            f.write(data)
        return f"/uploads/{clean_key}"

    client = _get_r2_client()
    client.put_object(
        Bucket=config.R2_BUCKET_NAME,
        Key=clean_key,
        Body=data,
        ContentType=content_type,
    )
    return f"{config.R2_PUBLIC_URL}/{clean_key}"
