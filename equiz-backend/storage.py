import os
import config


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


def upload_bytes(data: bytes, key: str, content_type: str) -> str:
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
