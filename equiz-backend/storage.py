import io
import os
import shutil
import subprocess
import tempfile
from PIL import Image, ImageOps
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


def is_svg_bytes(raw_bytes: bytes) -> bool:
    head = raw_bytes[:512].lstrip().lower()
    return head.startswith(b"<svg") or (head.startswith(b"<?xml") and b"<svg" in head)


def _detect_vector_ext(raw_bytes: bytes) -> str | None:
    if len(raw_bytes) >= 4 and raw_bytes[:4] == b"\xd7\xcd\xc6\x9a":
        return ".wmf"
    if len(raw_bytes) >= 4 and raw_bytes[:4] == b"\x01\x00\x09\x00":
        return ".wmf"
    if len(raw_bytes) >= 44 and raw_bytes[:4] == b"\x01\x00\x00\x00" and raw_bytes[40:44] == b" EMF":
        return ".emf"
    if is_svg_bytes(raw_bytes):
        return ".svg"
    return None


def _rasterize_with_soffice(raw_bytes: bytes, ext: str) -> bytes | None:
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        return None

    with tempfile.TemporaryDirectory() as tmpdir:
        in_path = os.path.join(tmpdir, f"image{ext}")
        out_path = os.path.join(tmpdir, "image.png")
        with open(in_path, "wb") as f:
            f.write(raw_bytes)
        proc = subprocess.run(
            [soffice, "--headless", "--convert-to", "png", "--outdir", tmpdir, in_path],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20,
            check=False,
        )
        if proc.returncode == 0 and os.path.isfile(out_path):
            with open(out_path, "rb") as f:
                return f.read()
    return None


def _open_image_with_fallback(raw_bytes: bytes) -> Image.Image:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            if getattr(opened, "is_animated", False):
                opened.seek(0)
            opened.load()
            opened = ImageOps.exif_transpose(opened)
            if opened.mode in ("RGBA", "LA") or (
                opened.mode == "P" and "transparency" in opened.info
            ):
                return opened.convert("RGBA")
            return opened.convert("RGB")
    except Exception:
        ext = _detect_vector_ext(raw_bytes)
        if ext:
            png_bytes = _rasterize_with_soffice(raw_bytes, ext)
            if png_bytes:
                with Image.open(io.BytesIO(png_bytes)) as opened:
                    opened.load()
                    if opened.mode in ("RGBA", "LA") or (
                        opened.mode == "P" and "transparency" in opened.info
                    ):
                        return opened.convert("RGBA")
                    return opened.convert("RGB")
        raise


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
    img = _open_image_with_fallback(raw_bytes)

    for dim in (max_dim, int(max_dim * 0.75), int(max_dim * 0.5)):
        work = img.copy()
        if max(work.width, work.height) > dim:
            work.thumbnail((dim, dim), Image.Resampling.LANCZOS)

        data = b""
        for quality in (82, 74, 66, 58, 50, 40):
            out_buf = io.BytesIO()
            work.save(out_buf, format="WEBP", quality=quality, method=4)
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