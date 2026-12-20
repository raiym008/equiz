import random
from datetime import datetime, timezone
from fastapi import HTTPException
from sqlalchemy.orm import Session

import config
from database import as_utc
from models import Deck, QuizAttempt
from security import generate_attempt_token, verify_attempt_token
from schemas import (
    QuizSessionOut,
    QuizItemPublic,
    McqPublicPayload,
    QuizSubmitRequest,
    QuizAttemptOut,
    QuizQuestionResult,
    QuizSingleAnswerRequest,
    QuizSingleAnswerResponse,
)

INSTANT_FEEDBACK_DISABLED_DETAIL = "Бұл тестте алдын ала тексеру өшірілген"


def is_instant_feedback_enabled(deck: Deck | None) -> bool:
    """Quizizz режимі әдепкі қосулы; мұғалім анық өшірсе ғана (False) емтихан режимі."""
    if deck is None:
        return False
    return bool((deck.settings or {}).get("instant_feedback", True))


def _score_item(item, raw_selected: list[str], scoring_mode: str) -> dict:
    """Бір сұрақты strict / partial ережесімен бағалайды және QuizQuestionResult dict қайтарады."""
    p = item.payload
    options = p.get("options", {}) or {}
    correct_keys = sorted(set(p.get("correct_keys", [])))
    selected_keys = sorted({k for k in (raw_selected or []) if k in options})
    correct_set = set(correct_keys)
    selected_set = set(selected_keys)

    is_correct = len(correct_set) > 0 and selected_set == correct_set
    is_partial = False

    if is_correct:
        raw_earned = float(item.points)
    elif scoring_mode == "partial" and len(correct_set) > 0:
        hits = len(selected_set & correct_set)
        wrongs = len(selected_set - correct_set)
        ratio = max(0.0, (hits - wrongs) / len(correct_set))
        raw_earned = round(ratio * item.points, 2)
        is_partial = raw_earned > 0.0
    else:
        raw_earned = 0.0

    return QuizQuestionResult(
        item_id=item.id,
        question=p["question"],
        images=p.get("images", []),
        options=options,
        selected_keys=selected_keys,
        correct_keys=correct_keys,
        points_earned=_clean_score(raw_earned) or 0,
        max_points=item.points,
        is_correct=is_correct,
        is_partial=is_partial,
    ).model_dump()


def _attempt_ordered_mcq_ids(attempt: QuizAttempt, deck: Deck) -> list[str]:
    mcq_ids = [i.id for i in deck.items if i.item_type == "mcq"]
    mcq_set = set(mcq_ids)
    ordered = [i for i in (attempt.question_order or []) if i in mcq_set]
    for item_id in mcq_ids:
        if item_id not in ordered:
            ordered.append(item_id)
    return ordered


def _sum_detail_points(details: list[dict]) -> float:
    return round(sum(float(d.get("points_earned", 0) or 0) for d in details), 2)


def _attempt_streaks(attempt: QuizAttempt) -> tuple[int, int]:
    meta = attempt.meta or {}
    return int(meta.get("streak", 0) or 0), int(meta.get("best_streak", 0) or 0)


def _calc_is_late(deck: Deck, started_at: datetime | None, now_utc: datetime) -> bool:
    limit_sec = (deck.settings or {}).get("time_limit_sec")
    start_utc = as_utc(started_at)
    if not limit_sec or not start_utc:
        return False
    return (now_utc - start_utc).total_seconds() > (limit_sec + config.SUBMIT_GRACE_SECONDS)


def _get_shuffled_option_keys(
    attempt: QuizAttempt, item_id: str, option_keys: list[str]
) -> list[str]:
    """
    Әр әрекет (attempt) пен сұрақ (item_id) үшін нұсқалар ретін араластырады.
    Бір attempt ішінде F5 жаңарту кезінде рет өзгермейді; бастапқы payload мутацияланбайды.
    """
    keys = list(option_keys)
    random.Random(f"{attempt.id}:{item_id}").shuffle(keys)
    return keys


def _build_public_items(
    deck: Deck, ordered_ids: list[str], attempt: QuizAttempt
) -> list[QuizItemPublic]:
    mcq_map = {i.id: i for i in deck.items if i.item_type == "mcq"}
    result = []
    for item_id in ordered_ids:
        item = mcq_map.get(item_id)
        if not item:
            continue
        p = item.payload
        options = p["options"]
        shuffled_option_order = _get_shuffled_option_keys(
            attempt, item.id, list(options.keys())
        )
        result.append(
            QuizItemPublic(
                id=item.id,
                order_index=item.order_index,
                points=item.points,
                payload=McqPublicPayload(
                    question=p["question"],
                    images=p.get("images", []),
                    options=options,
                    option_order=shuffled_option_order,
                    is_multi=len(p.get("correct_keys", [])) > 1,
                ),
            )
        )
    return result


def _clean_score(value: float | int | None) -> int | float | None:
    if value is None:
        return None
    rounded = round(float(value), 2)
    return int(rounded) if rounded == int(rounded) else rounded


def _calc_remaining_seconds(deck: Deck, started_at: datetime) -> int | None:
    limit = (deck.settings or {}).get("time_limit_sec")
    if not limit:
        return None
    start_utc = as_utc(started_at)
    elapsed = (datetime.now(timezone.utc) - start_utc).total_seconds()
    return max(0, int(limit - elapsed))


def _is_overdue(deck: Deck | None, started_at: datetime | None, now_utc: datetime) -> bool:
    if not deck or not started_at:
        return False
    limit_sec = (deck.settings or {}).get("time_limit_sec")
    if not limit_sec:
        return False
    start_utc = as_utc(started_at)
    if not start_utc:
        return False
    return (now_utc - start_utc).total_seconds() > (limit_sec + config.SUBMIT_GRACE_SECONDS)


def sync_stale_attempts(db: Session, stale_minutes: int = 5) -> int:
    """
    Аяқталмай қалған in_progress сессияларды тексереді:
    1) time_limit_sec + SUBMIT_GRACE_SECONDS асып кетсе -> status = 'expired', finished_at = now_utc
    2) last_active_at уақытынан stale_minutes (5 мин) өтсе -> status = 'abandoned', finished_at = last_active_at
    """
    now_utc = datetime.now(timezone.utc)
    stale_threshold_sec = stale_minutes * 60
    active_attempts = (
        db.query(QuizAttempt)
        .filter(QuizAttempt.status == "in_progress")
        .all()
    )
    updated_count = 0

    for attempt in active_attempts:
        deck = attempt.deck
        start_utc = as_utc(attempt.started_at)

        if _is_overdue(deck, start_utc, now_utc):
            attempt.status = "expired"
            attempt.finished_at = now_utc
            updated_count += 1
            continue

        last_active = as_utc(attempt.last_active_at) or start_utc
        if last_active and (now_utc - last_active).total_seconds() > stale_threshold_sec:
            attempt.status = "abandoned"
            attempt.finished_at = last_active
            updated_count += 1

    if updated_count > 0:
        db.commit()
    return updated_count


def heartbeat_participant_attempt(
    db: Session, attempt_id: str, session_token: str | None
) -> dict:
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="Тест сессиясы табылмады")

    if not verify_attempt_token(session_token, attempt.token_hash):
        raise HTTPException(status_code=403, detail="Сессия токені жарамсыз")

    now_utc = datetime.now(timezone.utc)
    deck = attempt.deck

    if attempt.status == "in_progress":
        if _is_overdue(deck, attempt.started_at, now_utc):
            attempt.status = "expired"
            attempt.finished_at = now_utc
            db.commit()
            return {
                "attempt_id": attempt.id,
                "status": attempt.status,
                "remaining_seconds": 0,
            }

        attempt.last_active_at = now_utc
        db.commit()
        return {
            "attempt_id": attempt.id,
            "status": attempt.status,
            "remaining_seconds": _calc_remaining_seconds(deck, attempt.started_at) if deck else None,
        }

    return {
        "attempt_id": attempt.id,
        "status": attempt.status,
        "remaining_seconds": 0,
    }


def stop_participant_attempt(db: Session, attempt_id: str) -> QuizAttemptOut:
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="Тест сессиясы табылмады")

    if attempt.status == "in_progress":
        now_utc = datetime.now(timezone.utc)
        attempt.status = "stopped"
        attempt.finished_at = now_utc
        db.commit()
        db.refresh(attempt)

    return format_attempt_out(attempt)


def start_participant_attempt(
    db: Session, share_code: str, participant_name: str
) -> QuizSessionOut:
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
    if not deck.is_active:
        raise HTTPException(status_code=403, detail="Бұл тест қазір жабық")

    mcq_items = [i for i in deck.items if i.item_type == "mcq"]
    if not mcq_items:
        raise HTTPException(status_code=400, detail="Бұл тестте сұрақтар жоқ")

    # Сұрақтарды араластырып, сол ретті сессияға бекітеміз
    shuffled_ids = [i.id for i in mcq_items]
    random.shuffle(shuffled_ids)

    raw_token, token_hash = generate_attempt_token()
    now_utc = datetime.now(timezone.utc)

    max_score = sum(i.points for i in mcq_items)

    # Бірдей атпен 10 адам кірсе де, әрқайсысына бірегей attempt_id жасалады
    attempt = QuizAttempt(
        deck_id=deck.id,
        participant_name=participant_name,
        token_hash=token_hash,
        status="in_progress",
        question_order=shuffled_ids,
        score=0,
        max_score=max_score,
        started_at=now_utc,
        last_active_at=now_utc,
    )
    db.add(attempt)
    db.commit()
    db.refresh(attempt)

    return QuizSessionOut(
        attempt_id=attempt.id,
        session_token=raw_token,
        participant_name=attempt.participant_name,
        status=attempt.status,
        deck_id=deck.id,
        title=deck.title,
        settings=deck.settings,
        started_at=as_utc(attempt.started_at),
        remaining_seconds=_calc_remaining_seconds(deck, attempt.started_at),
        items=_build_public_items(deck, shuffled_ids, attempt),
    )


def _raise_for_closed_status(status: str) -> None:
    if status == "completed":
        raise HTTPException(status_code=409, detail="Бұл тест әрекеті аяқталған")
    if status == "stopped":
        raise HTTPException(status_code=409, detail="Бұл тест әрекетін мұғалім тоқтатқан")
    if status == "expired":
        raise HTTPException(status_code=409, detail="Тест уақыты аяқталған")
    if status == "abandoned":
        raise HTTPException(status_code=409, detail="Тест сессиясы үзілген")
    raise HTTPException(status_code=409, detail="Тест сессиясы жабық")


def resume_participant_attempt(
    db: Session, attempt_id: str, session_token: str | None, skip_token_check: bool = False
) -> QuizSessionOut:
    """Қатысушы бетті кездейсоқ жаңартып жіберсе, сол сессияны жалғастырады."""
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="Тест сессиясы табылмады")

    if not skip_token_check and not verify_attempt_token(session_token, attempt.token_hash):
        raise HTTPException(status_code=403, detail="Сессия токені жарамсыз")

    if attempt.status != "in_progress":
        _raise_for_closed_status(attempt.status)

    now_utc = datetime.now(timezone.utc)
    deck = attempt.deck
    if _is_overdue(deck, attempt.started_at, now_utc):
        attempt.status = "expired"
        attempt.finished_at = now_utc
        db.commit()
        raise HTTPException(status_code=409, detail="Тест уақыты аяқталған")

    attempt.last_active_at = now_utc
    db.commit()

    ordered_ids = attempt.question_order or [
        i.id for i in deck.items if i.item_type == "mcq"
    ]
    saved_details = list(attempt.details or [])
    streak, best_streak = _attempt_streaks(attempt)

    return QuizSessionOut(
        attempt_id=attempt.id,
        session_token=None,
        participant_name=attempt.participant_name,
        status=attempt.status,
        deck_id=deck.id,
        title=deck.title,
        settings=deck.settings,
        started_at=as_utc(attempt.started_at),
        remaining_seconds=_calc_remaining_seconds(deck, attempt.started_at),
        items=_build_public_items(deck, ordered_ids, attempt),
        answered_item_ids=[d.get("item_id") for d in saved_details if d.get("item_id")],
        current_score=_clean_score(_sum_detail_points(saved_details)) or 0,
        streak=streak,
        best_streak=best_streak,
    )


def format_attempt_out(attempt: QuizAttempt) -> QuizAttemptOut:
    start_utc = as_utc(attempt.started_at)
    last_active_utc = as_utc(attempt.last_active_at)
    end_utc = as_utc(attempt.finished_at)
    duration = None
    if start_utc and end_utc:
        duration = max(0, int((end_utc - start_utc).total_seconds()))

    return QuizAttemptOut(
        attempt_id=attempt.id,
        participant_name=attempt.participant_name,
        status=attempt.status,
        is_late=attempt.is_late,
        deck_id=attempt.deck_id,
        deck_title=attempt.deck.title if attempt.deck else "Тест",
        score=_clean_score(attempt.score),
        max_score=attempt.max_score,
        started_at=start_utc,
        last_active_at=last_active_utc,
        finished_at=end_utc,
        duration_seconds=duration,
        details=[QuizQuestionResult(**d) for d in (attempt.details or [])],
    )


def submit_participant_attempt(
    db: Session,
    attempt_id: str,
    req: QuizSubmitRequest,
    session_token: str | None,
    skip_token_check: bool = False
) -> QuizAttemptOut:
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="Тест сессиясы табылмады")

    if not skip_token_check and not verify_attempt_token(session_token, attempt.token_hash):
        raise HTTPException(status_code=403, detail="Сессия токені жарамсыз")

    # Идемпотенттілік: егер батырма екі рет басылса, қате бермей дайын нәтижені қайтарамыз
    if attempt.status == "completed":
        return format_attempt_out(attempt)

    if attempt.status != "in_progress":
        _raise_for_closed_status(attempt.status)

    deck = attempt.deck
    deck_settings = deck.settings or {}
    scoring_mode = deck_settings.get("scoring_mode", "strict")
    mcq_items = {i.id: i for i in deck.items if i.item_type == "mcq"}

    now_utc = datetime.now(timezone.utc)
    start_utc = as_utc(attempt.started_at)
    limit_sec = deck_settings.get("time_limit_sec")
    is_late = False
    if limit_sec and start_utc:
        elapsed = (now_utc - start_utc).total_seconds()
        if elapsed > (limit_sec + config.SUBMIT_GRACE_SECONDS):
            is_late = True

    submitted_map = {a.item_id: a.selected_keys for a in req.answers}
    ordered_ids = _attempt_ordered_mcq_ids(attempt, deck)
    # /answer арқылы алдын ала берілген жауаптар беделенеді (қайта бағаланбайды)
    existing_details = {
        d.get("item_id"): d for d in (attempt.details or []) if d.get("item_id")
    }

    max_score = 0
    details: list[dict] = []

    for item_id in ordered_ids:
        item = mcq_items.get(item_id)
        if not item:
            continue
        if item_id in existing_details:
            details.append(existing_details[item_id])
        else:
            details.append(
                _score_item(item, submitted_map.get(item_id, []), scoring_mode)
            )
        max_score += item.points

    attempt.score = _sum_detail_points(details)
    attempt.max_score = max_score
    attempt.details = details
    attempt.status = "completed"
    attempt.last_active_at = now_utc
    attempt.finished_at = now_utc
    attempt.is_late = is_late

    db.commit()
    db.refresh(attempt)

    return format_attempt_out(attempt)


def _build_single_answer_response(
    attempt: QuizAttempt, deck: Deck, detail: dict
) -> QuizSingleAnswerResponse:
    details = list(attempt.details or [])
    ordered_ids = _attempt_ordered_mcq_ids(attempt, deck)
    streak, best_streak = _attempt_streaks(attempt)
    max_score = attempt.max_score or sum(
        i.points for i in deck.items if i.item_type == "mcq"
    )
    is_finished = attempt.status == "completed"

    return QuizSingleAnswerResponse(
        item_id=detail["item_id"],
        is_correct=bool(detail.get("is_correct")),
        is_partial=bool(detail.get("is_partial")),
        selected_keys=list(detail.get("selected_keys", [])),
        correct_keys=list(detail.get("correct_keys", [])),
        points_earned=detail.get("points_earned", 0) or 0,
        max_points=int(detail.get("max_points", 0) or 0),
        current_score=_clean_score(_sum_detail_points(details)) or 0,
        max_score=int(max_score),
        streak=streak,
        best_streak=best_streak,
        answered_count=len(details),
        total_questions=len(ordered_ids),
        is_finished=is_finished,
        final_result=format_attempt_out(attempt) if is_finished else None,
    )


def answer_single_question(
    db: Session,
    attempt_id: str,
    req: QuizSingleAnswerRequest,
    session_token: str | None,
) -> QuizSingleAnswerResponse:
    """
    Quizizz режимі: бір сұраққа жауапты бірден бағалайды, сақтайды және құлыптайды.
    Қайта жауап беру ешқашан қайта бағаланбайды (идемпотентті), сондықтан дұрыс жауапты
    алдын ала біліп алу мүмкін емес.
    """
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="Тест сессиясы табылмады")

    if not verify_attempt_token(session_token, attempt.token_hash):
        raise HTTPException(status_code=403, detail="Сессия токені жарамсыз")

    deck = attempt.deck
    if not is_instant_feedback_enabled(deck):
        raise HTTPException(status_code=403, detail=INSTANT_FEEDBACK_DISABLED_DETAIL)

    # Идемпотенттілік: бұрын жауап берілген сұрақ қайта бағаланбайды
    for saved in attempt.details or []:
        if saved.get("item_id") == req.item_id:
            return _build_single_answer_response(attempt, deck, saved)

    if attempt.status != "in_progress":
        _raise_for_closed_status(attempt.status)

    ordered_ids = _attempt_ordered_mcq_ids(attempt, deck)
    item = next(
        (
            i
            for i in deck.items
            if i.id == req.item_id and i.item_type == "mcq" and i.id in ordered_ids
        ),
        None,
    )
    if not item:
        raise HTTPException(status_code=404, detail="Сұрақ табылмады")

    scoring_mode = (deck.settings or {}).get("scoring_mode", "strict")
    detail = _score_item(item, req.selected_keys, scoring_mode)
    now_utc = datetime.now(timezone.utc)

    details = list(attempt.details or []) + [detail]
    streak, best_streak = _attempt_streaks(attempt)
    streak = streak + 1 if detail["is_correct"] else 0
    best_streak = max(best_streak, streak)

    meta = dict(attempt.meta or {})
    meta["streak"] = streak
    meta["best_streak"] = best_streak

    # JSON бағандарын толық ауыстырамыз (SQLAlchemy өзгерісті анық байқауы үшін)
    attempt.details = details
    attempt.meta = meta
    attempt.score = _sum_detail_points(details)
    attempt.last_active_at = now_utc

    answered_ids = {d.get("item_id") for d in details}
    if all(item_id in answered_ids for item_id in ordered_ids):
        attempt.status = "completed"
        attempt.finished_at = now_utc
        attempt.is_late = _calc_is_late(deck, attempt.started_at, now_utc)
        attempt.max_score = sum(
            i.points for i in deck.items if i.item_type == "mcq" and i.id in ordered_ids
        )

    db.commit()
    db.refresh(attempt)

    return _build_single_answer_response(attempt, deck, detail)