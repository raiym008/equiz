import io
import os
import time
import shutil
import uuid
import zipfile
from fastapi import APIRouter, UploadFile, File, HTTPException, Depends, Header, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session
from urllib.parse import quote

import config
import storage
from database import get_db
from models import Deck, StudyItem, QuizAttempt, FlashcardProgress
from parser import parse_universal_equiz
from security import (
    require_admin,
    start_quiz_limiter,
    admin_limiter,
    admin_verify_limiter,
)
from services.quiz_service import (
    start_participant_attempt,
    resume_participant_attempt,
    submit_participant_attempt,
    heartbeat_participant_attempt,
    stop_participant_attempt,
    sync_stale_attempts,
    answer_single_question,
    is_instant_feedback_enabled,
    format_attempt_out,
)
from schemas import (
    DeckCreate,
    DeckOut,
    DeckSummary,
    StudyItemCreate,
    StudyItemOut,
    SharedQuizInfo,
    QuizStartRequest,
    QuizSessionOut,
    QuizSubmitRequest,
    QuizAttemptOut,
    QuizSingleAnswerRequest,
    QuizSingleAnswerResponse,
    FlashcardStudyItem,
    FlashcardMarkRequest,
)

router = APIRouter(prefix="/api")


class AnswerCheckRequest(BaseModel):
    item_id: str
    selected_keys: list[str] = []


def _deck_to_out(deck: Deck) -> DeckOut:
    return DeckOut(
        id=deck.id,
        share_code=deck.share_code,
        title=deck.title,
        description=deck.description,
        source_file_url=deck.source_file_url,
        source_file_name=deck.source_file_name,
        mode=deck.mode,
        is_active=deck.is_active,
        settings=deck.settings,
        created_at=deck.created_at,
        items=[
            StudyItemOut(
                id=item.id,
                order_index=item.order_index,
                item_type=item.item_type,
                points=item.points,
                payload=item.payload,
            )
            for item in deck.items
        ],
    )


# =====================================================================
# 1. ҚАТЫСУШЫЛАРҒА АРНАЛҒАН АШЫҚ МАРШРУТТАР (ТЕК АТЫМЕН КІРУ)
# =====================================================================

@router.get("/public/quizzes/{share_code}", response_model=SharedQuizInfo)
def get_public_quiz_info(share_code: str, db: Session = Depends(get_db)):
    """1-қадам: Қатысушы сілтемені ашқанда тест атауы мен қысқаша ақпаратын көреді."""
    deck = (
        db.query(Deck)
        .filter(
            Deck.share_code == share_code,
            Deck.is_archived.is_(False),
            Deck.mode == "quiz",
        )
        .first()
    )
    if not deck:
        raise HTTPException(status_code=404, detail="Тест сілтемесі табылмады")

    mcq_count = sum(1 for i in deck.items if i.item_type == "mcq")
    return SharedQuizInfo(
        share_code=deck.share_code,
        title=deck.title,
        description=deck.description,
        question_count=mcq_count,
        time_limit_sec=(deck.settings or {}).get("time_limit_sec"),
        is_active=deck.is_active,
        instant_feedback=is_instant_feedback_enabled(deck),
    )


@router.post(
    "/public/quizzes/{share_code}/start",
    response_model=QuizSessionOut,
    dependencies=[Depends(start_quiz_limiter)],
)
def start_public_quiz(
    share_code: str,
    req: QuizStartRequest,
    db: Session = Depends(get_db),
):
    """2-қадам: Қатысушы тек атын енгізеді -> бірегей attempt_id жасалып тест басталады."""
    return start_participant_attempt(db, share_code, req.participant_name)


@router.get("/public/attempts/{attempt_id}", response_model=QuizSessionOut)
def resume_public_attempt(
    attempt_id: str,
    x_attempt_token: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """Бетті кездейсоқ жаңартып жіберген жағдайда сессияны қалпына келтіру."""
    return resume_participant_attempt(db, attempt_id, x_attempt_token)


@router.post("/public/attempts/{attempt_id}/heartbeat")
def heartbeat_public_attempt(
    attempt_id: str,
    x_attempt_token: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """Белсенді тест сессиясының тіршілік сигналы (әр 25 секунд сайын)."""
    return heartbeat_participant_attempt(db, attempt_id, x_attempt_token)


@router.post(
    "/public/attempts/{attempt_id}/answer",
    response_model=QuizSingleAnswerResponse,
)
def answer_public_question(
    attempt_id: str,
    req: QuizSingleAnswerRequest,
    x_attempt_token: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """Quizizz режимі: бір сұраққа жауап беру (бірден бағаланып, құлыпталады)."""
    return answer_single_question(db, attempt_id, req, x_attempt_token)


@router.post("/public/attempts/{attempt_id}/submit", response_model=QuizAttemptOut)
def submit_public_attempt(
    attempt_id: str,
    req: QuizSubmitRequest,
    x_attempt_token: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """3-қадам: Тестті аяқтау және бірегей attempt_id бойынша бағалау."""
    return submit_participant_attempt(db, attempt_id, req, x_attempt_token)


# =====================================================================
# 2. ӘКІМШІ / МҰҒАЛІМ ПАНЕЛІ МАРШРУТТАРЫ
# =====================================================================

ADMIN_DEPS = [Depends(require_admin), Depends(admin_limiter)]
MAX_DOCX_ZIP_ENTRIES = 250
MAX_DOCX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024  # 10 MB

ALLOWED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
ALLOWED_IMAGE_CONTENT_TYPES = {"image/png", "image/jpeg", "image/jpg", "image/webp"}


def _validate_docx_zip(raw_bytes: bytes) -> None:
    """ZIP-бомбалардан және жалған .docx файлдардан қорғау."""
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


@router.get(
    "/admin/verify",
    dependencies=[Depends(require_admin), Depends(admin_verify_limiter)],
)
def verify_admin():
    return {"ok": True}


@router.post(
    "/upload-image",
    dependencies=ADMIN_DEPS,
)
def upload_manual_image(file: UploadFile = File(...)):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Сурет файлы таңдалмады")

    ext = os.path.splitext(file.filename)[1].lower()
    content_type = (file.content_type or "").lower()
    if ext not in ALLOWED_IMAGE_EXTENSIONS and content_type not in ALLOWED_IMAGE_CONTENT_TYPES:
        raise HTTPException(
            status_code=400,
            detail="Тек PNG, JPG, JPEG немесе WEBP форматындағы суретті жүктеңіз",
        )

    raw_bytes = file.file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Бос файлды жүктеу мүмкін емес")
    if len(raw_bytes) > config.MAX_RAW_IMAGE_INPUT_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Бастапқы сурет көлемі 5 МБ-тан аспауы керек",
        )

    try:
        webp_bytes = storage.compress_image_to_webp(raw_bytes)
    except ValueError as ve:
        raise HTTPException(status_code=413, detail=str(ve))
    except Exception:
        raise HTTPException(status_code=400, detail="Сурет файлын оқу мүмкін болмады")

    try:
        key = f"manual/images/{uuid.uuid4().hex}.webp"
        url = storage.upload_bytes(webp_bytes, key, "image/webp")
    except ValueError as ve:
        raise HTTPException(status_code=413, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Суретті сақтау қатесі: {str(e)}")

    return {"url": url}


@router.post(
    "/decks/parse",
    response_model=list[StudyItemCreate],
    dependencies=ADMIN_DEPS,
)
def parse_deck_file(response: Response, file: UploadFile = File(...)):
    if not file.filename or not file.filename.lower().endswith(".docx"):
        raise HTTPException(status_code=400, detail="Тек .docx форматындағы файлды жүктеңіз")

    # Файл өлшемін тексеру (қатаң 0.5 МБ = 512 КБ шектеу)
    raw_bytes = file.file.read()
    if len(raw_bytes) > config.MAX_DOCX_SIZE_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Файл көлемі 0.5 МБ-тан аспауы керек",
        )

    # ZIP-бомба тексерісі (дискіге жазбас бұрын және парсерді шақырмас бұрын)
    _validate_docx_zip(raw_bytes)

    base_name = os.path.basename(file.filename)
    ext = os.path.splitext(base_name)[1].lower()  # .docx
    draft_deck_id = str(uuid.uuid4())
    safe_filename = f"{int(time.time())}_{draft_deck_id}{ext}"
    file_path = os.path.join(config.UPLOAD_DIR, safe_filename)

    try:
        with open(file_path, "wb") as buffer:
            buffer.write(raw_bytes)

        # Жауаптары бар бастапқы .docx файлын ашық URL-ге жүктемейміз (әдепкі STORE_RAW_DOCX=false)
        source_url = ""
        if config.STORE_RAW_DOCX:
            source_url = storage.upload_bytes(
                raw_bytes,
                f"decks/{draft_deck_id}/source{ext}",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        parsed_items = parse_universal_equiz(file_path, deck_id=draft_deck_id)

        # Header-ге тек ASCII таңбаларды ғана жібереміз
        if source_url:
            response.headers["X-Source-File-Url"] = source_url
        response.headers["X-Source-File-Name"] = quote(base_name)
    except ValueError as ve:
        raise HTTPException(status_code=413, detail=str(ve))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Файлды талдау қатесі: {str(e)}")
    finally:
        # Сервер дискісі толып қалмауы үшін уақытша файлды өшіреміз
        if os.path.exists(file_path):
            os.remove(file_path)

    if not parsed_items:
        raise HTTPException(status_code=400, detail="Файл ішінен тест сұрақтары табылмады")

    return parsed_items


@router.get("/decks", response_model=list[DeckSummary], dependencies=ADMIN_DEPS)
def list_decks(db: Session = Depends(get_db)):
    decks = (
        db.query(Deck)
        .filter(Deck.is_archived.is_(False))
        .order_by(Deck.created_at.desc())
        .all()
    )
    summaries = []
    for d in decks:
        mcq_count = sum(1 for i in d.items if i.item_type == "mcq")
        fc_count = sum(1 for i in d.items if i.item_type == "flashcard")
        ticket_count = sum(1 for i in d.items if i.item_type == "ticket")
        summaries.append(
            DeckSummary(
                id=d.id,
                share_code=d.share_code,
                title=d.title,
                description=d.description,
                mode=d.mode,
                is_active=d.is_active,
                item_count=len(d.items),
                mcq_count=mcq_count,
                flashcard_count=fc_count,
                ticket_count=ticket_count,
                attempt_count=len(d.attempts),
                created_at=d.created_at,
            )
        )
    return summaries


@router.post(
    "/decks",
    response_model=DeckOut,
    status_code=201,
    dependencies=ADMIN_DEPS,
)
def create_deck(payload: DeckCreate, db: Session = Depends(get_db)):
    deck = Deck(
        title=payload.title.strip(),
        description=payload.description.strip() if payload.description else None,
        source_file_url=payload.source_file_url,
        source_file_name=payload.source_file_name,
        is_active=payload.is_active,
        settings=payload.settings.model_dump(),
    )
    for idx, item in enumerate(payload.items):
        deck.items.append(
            StudyItem(
                order_index=idx,
                item_type=item.item_type,
                points=item.points,
                payload=item.payload.model_dump(),
            )
        )
    db.add(deck)
    db.commit()
    db.refresh(deck)
    return _deck_to_out(deck)


@router.get("/decks/{deck_id}", response_model=DeckOut, dependencies=ADMIN_DEPS)
def get_deck(deck_id: str, db: Session = Depends(get_db)):
    deck = (
        db.query(Deck)
        .filter(Deck.id == deck_id, Deck.is_archived.is_(False), Deck.mode == "quiz")
        .first()
    )
    if not deck:
        raise HTTPException(status_code=404, detail="Материал табылмады")
    return _deck_to_out(deck)


@router.put("/decks/{deck_id}", response_model=DeckOut, dependencies=ADMIN_DEPS)
def update_deck(deck_id: str, payload: DeckCreate, db: Session = Depends(get_db)):
    deck = (
        db.query(Deck)
        .filter(Deck.id == deck_id, Deck.is_archived.is_(False), Deck.mode == "quiz")
        .first()
    )
    if not deck:
        raise HTTPException(status_code=404, detail="Материал табылмады")

    deck.title = payload.title.strip()
    deck.description = payload.description.strip() if payload.description else None
    deck.is_active = payload.is_active
    deck.settings = payload.settings.model_dump()

    deck.items.clear()
    db.flush()

    for idx, item in enumerate(payload.items):
        deck.items.append(
            StudyItem(
                order_index=idx,
                item_type=item.item_type,
                points=item.points,
                payload=item.payload.model_dump(),
            )
        )

    db.commit()
    db.refresh(deck)
    return _deck_to_out(deck)


@router.delete("/decks/{deck_id}", dependencies=ADMIN_DEPS)
def archive_deck(deck_id: str, db: Session = Depends(get_db)):
    """Soft Delete: бұрынғы студенттердің нәтижелері жоғалып кетпеуі үшін тест мұрағатталады."""
    deck = db.query(Deck).filter(Deck.id == deck_id, Deck.is_archived.is_(False)).first()
    if not deck:
        raise HTTPException(status_code=404, detail="Материал табылмады")
    deck.is_archived = True
    deck.is_active = False
    db.commit()
    return {"message": "Материал мұрағатталды (нәтижелер сақталды)", "deck_id": deck_id}


@router.get(
    "/decks/{deck_id}/results",
    response_model=list[QuizAttemptOut],
    dependencies=ADMIN_DEPS,
)
def list_deck_results(deck_id: str, db: Session = Depends(get_db)):
    """Әкімші панелі: әр қатысушының аты, attempt_id, бастаған/аяқтаған уақыты және жауаптары."""
    deck = db.query(Deck).filter(Deck.id == deck_id).first()
    if not deck:
        raise HTTPException(status_code=404, detail="Материал табылмады")

    sync_stale_attempts(db)
    attempts = (
        db.query(QuizAttempt)
        .filter(QuizAttempt.deck_id == deck_id)
        .order_by(QuizAttempt.started_at.desc())
        .all()
    )
    return [format_attempt_out(a) for a in attempts]


@router.get(
    "/results/{attempt_id}",
    response_model=QuizAttemptOut,
    dependencies=ADMIN_DEPS,
)
def get_result_by_id(attempt_id: str, db: Session = Depends(get_db)):
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="Нәтиже табылмады")
    return format_attempt_out(attempt)


@router.post(
    "/results/{attempt_id}/stop",
    response_model=QuizAttemptOut,
    dependencies=ADMIN_DEPS,
)
def stop_result_attempt(attempt_id: str, db: Session = Depends(get_db)):
    """Белсенді in_progress тест сессиясын әкімші тарапынан мәжбүрлі тоқтату."""
    return stop_participant_attempt(db, attempt_id)


# --- КАРТОЧКАЛАР (FLASHCARDS) ---
@router.get(
    "/decks/{deck_id}/flashcards",
    response_model=list[FlashcardStudyItem],
    dependencies=ADMIN_DEPS,
)
def get_flashcards(deck_id: str, only_review: bool = False, db: Session = Depends(get_db)):
    deck = (
        db.query(Deck)
        .filter(Deck.id == deck_id, Deck.is_archived.is_(False), Deck.mode == "quiz")
        .first()
    )
    if not deck:
        raise HTTPException(status_code=404, detail="Материал табылмады")

    fc_items = [i for i in deck.items if i.item_type == "flashcard"]
    result: list[FlashcardStudyItem] = []

    for item in fc_items:
        status = item.progress.status if item.progress else "new"
        review_count = item.progress.review_count if item.progress else 0
        if only_review and status == "known":
            continue
        result.append(
            FlashcardStudyItem(
                id=item.id,
                order_index=item.order_index,
                front=item.payload["front"],
                back=item.payload["back"],
                status=status,
                review_count=review_count,
            )
        )
    return result


@router.post(
    "/decks/{deck_id}/flashcards/{item_id}/mark",
    dependencies=ADMIN_DEPS,
)
def mark_flashcard(
    deck_id: str,
    item_id: str,
    req: FlashcardMarkRequest,
    db: Session = Depends(get_db),
):
    item = (
        db.query(StudyItem)
        .filter(
            StudyItem.id == item_id,
            StudyItem.deck_id == deck_id,
            StudyItem.item_type == "flashcard",
        )
        .first()
    )
    if not item:
        raise HTTPException(status_code=404, detail="Карточка табылмады")

    prog = db.query(FlashcardProgress).filter(FlashcardProgress.item_id == item_id).first()
    if not prog:
        prog = FlashcardProgress(
            deck_id=deck_id,
            item_id=item_id,
            status=req.status,
            review_count=1 if req.status == "review" else 0,
        )
        db.add(prog)
    else:
        prog.status = req.status
        if req.status == "review":
            prog.review_count += 1

    db.commit()
    return {"item_id": item_id, "status": prog.status, "review_count": prog.review_count}


@router.post(
    "/decks/{deck_id}/flashcards/reset",
    dependencies=ADMIN_DEPS,
)
def reset_flashcards(deck_id: str, db: Session = Depends(get_db)):
    db.query(FlashcardProgress).filter(FlashcardProgress.deck_id == deck_id).delete()
    db.commit()
    return {"message": "Карточкалар прогресі қалпына келтірілді"}


# =====================================================================
# 3. ҚОСЫМША МАРШРУТТАР (НӘТИЖЕЛЕР, ФЛЕШКАРТАЛАР, ТЕКСЕРУ, ӘКІМШІ ТЕСТІ)
# =====================================================================

@router.get(
    "/results",
    response_model=list[QuizAttemptOut],
    dependencies=ADMIN_DEPS,
)
def list_all_results(db: Session = Depends(get_db)):
    sync_stale_attempts(db)
    attempts = (
        db.query(QuizAttempt)
        .order_by(QuizAttempt.started_at.desc())
        .all()
    )
    return [format_attempt_out(a) for a in attempts]


@router.get("/public/quizzes/{share_code}/flashcards")
def get_public_flashcards(share_code: str, db: Session = Depends(get_db)):
    deck = (
        db.query(Deck)
        .filter(
            Deck.share_code == share_code,
            Deck.is_archived.is_(False),
            Deck.is_active.is_(True),
            Deck.mode == "quiz",
        )
        .first()
    )
    if not deck:
        raise HTTPException(status_code=404, detail="Тест табылмады")

    return [
        {
            "id": item.id,
            "question": item.payload.get("front", ""),
            "answer": item.payload.get("back", ""),
        }
        for item in deck.items
        if item.item_type == "flashcard"
    ]


@router.post("/public/attempts/{attempt_id}/check")
def check_public_answer(
    attempt_id: str,
    req: AnswerCheckRequest,
    x_attempt_token: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """
    Бұрынғы клиенттермен үйлесімділік үшін. Жауапты негізгі /answer логикасы арқылы
    бекітеді (құлыптайды) — сондықтан бір сұрақты қайта-қайта тексеріп дұрыс
    жауапты алдын ала біліп алу мүмкін емес.
    """
    res = answer_single_question(
        db,
        attempt_id,
        QuizSingleAnswerRequest(item_id=req.item_id, selected_keys=req.selected_keys),
        x_attempt_token,
    )
    return {
        "item_id": res.item_id,
        "is_correct": res.is_correct,
        "is_partial": res.is_partial,
        "correct_keys": res.correct_keys,
        "selected_keys": res.selected_keys,
    }


@router.get(
    "/decks/{deck_id}/quiz",
    response_model=QuizSessionOut,
    dependencies=ADMIN_DEPS,
)
def start_admin_quiz(deck_id: str, db: Session = Depends(get_db)):
    deck = (
        db.query(Deck)
        .filter(Deck.id == deck_id, Deck.is_archived.is_(False), Deck.mode == "quiz")
        .first()
    )
    if not deck:
        raise HTTPException(status_code=404, detail="Материал табылмады")
    return start_participant_attempt(db, deck.share_code, "Әкімші")


@router.post(
    "/decks/{deck_id}/quiz/submit",
    response_model=QuizAttemptOut,
    dependencies=ADMIN_DEPS,
)
def submit_admin_quiz(
    deck_id: str,
    req: QuizSubmitRequest,
    attempt_id: str | None = None,
    db: Session = Depends(get_db),
):
    target_attempt_id = attempt_id or req.attempt_id
    if target_attempt_id:
        target_attempt = (
            db.query(QuizAttempt)
            .filter(
                QuizAttempt.id == target_attempt_id,
                QuizAttempt.deck_id == deck_id,
            )
            .first()
        )
    else:
        target_attempt = (
            db.query(QuizAttempt)
            .filter(QuizAttempt.deck_id == deck_id, QuizAttempt.status == "in_progress")
            .order_by(QuizAttempt.started_at.desc())
            .first()
        )
    if not target_attempt:
        raise HTTPException(status_code=404, detail="Белсенді тест сессиясы табылмады")
    return submit_participant_attempt(
        db, target_attempt.id, req, None, skip_token_check=True
    )