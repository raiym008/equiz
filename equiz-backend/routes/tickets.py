import io
import os
import time
import uuid
import zipfile
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.orm import Session

import config
from database import get_db
from models import Deck, StudyItem
from schemas import TicketItemOut, TicketUploadResponse
from security import admin_limiter, require_admin
from ticket_parser import parse_tickets_docx

router = APIRouter(prefix="/api", tags=["tickets"])

ADMIN_DEPS = [Depends(require_admin), Depends(admin_limiter)]
MAX_DOCX_ZIP_ENTRIES = 250
MAX_DOCX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024  # 10 MB


def _validate_docx_zip(raw_bytes: bytes) -> None:
    """ZIP-бомбалардан және жарамсыз .docx файлдардан қорғау."""
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Бос файлды жүктеу мүмкін емес")

    buf = io.BytesIO(raw_bytes)
    if not zipfile.is_zipfile(buf):
        raise HTTPException(
            status_code=400,
            detail="Жарамсыз .docx файлы (ZIP құрылымы бұзылған)",
        )

    buf.seek(0)
    try:
        with zipfile.ZipFile(buf, "r") as zf:
            infos = zf.infolist()
            if len(infos) > MAX_DOCX_ZIP_ENTRIES:
                raise HTTPException(
                    status_code=413,
                    detail=f"Файл ішіндегі жазбалар саны тым көп (макс. {MAX_DOCX_ZIP_ENTRIES})",
                )
            total_uncompressed = 0
            for info in infos:
                if info.file_size < 0:
                    raise HTTPException(status_code=400, detail="Жарамсыз ZIP жазбасы")
                total_uncompressed += info.file_size
                if total_uncompressed > MAX_DOCX_UNCOMPRESSED_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="Ашылған файл көлемі 10 МБ шегінен асып кетті",
                    )
            if "word/document.xml" not in {info.filename for info in infos}:
                raise HTTPException(
                    status_code=400,
                    detail="Жарамды Word (.docx) құжаты емес",
                )
    except HTTPException:
        raise
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Зақымдалған .docx файлы")


@router.post(
    "/tickets/upload",
    response_model=TicketUploadResponse,
    status_code=201,
    dependencies=ADMIN_DEPS,
)
def upload_tickets_docx(
    file: UploadFile = File(...),
    title: str | None = Form(default=None),
    db: Session = Depends(get_db),
):
    if not file.filename or not file.filename.lower().endswith(".docx"):
        raise HTTPException(status_code=400, detail="Тек .docx форматындағы файлды жүктеңіз")

    raw_bytes = file.file.read()
    if len(raw_bytes) > config.MAX_DOCX_SIZE_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Файл көлемі 0.5 МБ-тан аспауы керек",
        )

    _validate_docx_zip(raw_bytes)

    base_name = os.path.basename(file.filename)
    ext = os.path.splitext(base_name)[1].lower()
    deck_id = str(uuid.uuid4())
    safe_filename = f"{int(time.time())}_{deck_id}{ext}"
    file_path = os.path.join(config.UPLOAD_DIR, safe_filename)

    try:
        with open(file_path, "wb") as buffer:
            buffer.write(raw_bytes)
        parsed_tickets = parse_tickets_docx(file_path, deck_id=deck_id)
    except ValueError as ve:
        raise HTTPException(status_code=413, detail=str(ve))
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Файлды талдау қатесі: {str(exc)}")
    finally:
        if os.path.exists(file_path):
            os.remove(file_path)

    if not parsed_tickets:
        raise HTTPException(status_code=400, detail="Файл ішінен билет сұрақтары табылмады")

    deck_title = (title or "").strip() or os.path.splitext(base_name)[0] or "Билет жинағы"
    deck = Deck(
        id=deck_id,
        title=deck_title[:255],
        description=None,
        source_file_name=base_name[:255],
        mode="ticket",
        is_active=True,
        settings={
            "time_limit_sec": None,
            "instant_feedback": False,
            "scoring_mode": "strict",
        },
    )

    for idx, ticket in enumerate(parsed_tickets):
        deck.items.append(
            StudyItem(
                order_index=idx,
                item_type="ticket",
                ticket_number=ticket["ticket_number"],
                points=1,
                payload={
                    "question": ticket["question_text"],
                    "image_url": ticket["image_url"],
                    "images": ticket["images"],
                    "options": None,
                    "correct_answer": None,
                },
            )
        )

    db.add(deck)
    db.commit()

    return TicketUploadResponse(
        deck_id=deck.id,
        mode="ticket",
        count=len(parsed_tickets),
    )


@router.get(
    "/tickets/{deck_id}",
    response_model=list[TicketItemOut],
    dependencies=ADMIN_DEPS,
)
def get_deck_tickets(deck_id: str, db: Session = Depends(get_db)):
    deck = (
        db.query(Deck)
        .filter(
            Deck.id == deck_id,
            Deck.mode == "ticket",
            Deck.is_archived.is_(False),
        )
        .first()
    )
    if not deck:
        raise HTTPException(status_code=404, detail="Билет жинағы табылмады")

    result: list[TicketItemOut] = []
    for item in deck.items:
        if item.item_type != "ticket":
            continue
        payload = item.payload or {}
        images = payload.get("images") or []
        image_url = payload.get("image_url") or (images[0] if images else None)
        result.append(
            TicketItemOut(
                id=item.id,
                ticket_number=item.ticket_number,
                question_text=payload.get("question", ""),
                image_url=image_url,
            )
        )
    return result
