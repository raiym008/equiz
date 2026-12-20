import logging
import re
import uuid
from docx import Document

from parser import _extract_paragraph_images, _iter_body_paragraphs

logger = logging.getLogger("equiz.ticket_parser")

# Билет тақырыбы үлгілері:
# - "Билет 1", "Билет №1", "Билет #1:", "Билет 1 — ..."
# - "1-билет", "1-билет:"
# - "№1", "№ 1.", "№1)"
# - "1.", "1)"
_BILET_HEADER_RE = re.compile(
    r"^\s*билет\s*(?:№|#)?\s*(\d+)(?!\s*[-–—]\s*\d)(?:\s*(?:[-–—.:)]|\s)\s*(.*)|$)$",
    re.IGNORECASE,
)
_NUM_BILET_HEADER_RE = re.compile(
    r"^\s*(\d+)\s*[-–—]?\s*билет(?:\s*(?:[-–—.:)]|\s)\s*(.*)|$)$",
    re.IGNORECASE,
)
_NO_HEADER_RE = re.compile(
    r"^\s*№\s*(\d+)(?!\s*[-–—]\s*\d)(?:\s*(?:[-–—.:)]|\s)\s*(.*)|$)$",
    re.IGNORECASE,
)
_NUM_DOT_PAREN_RE = re.compile(r"^\s*(\d+)\s*[\.\)](?!\d)\s*(.*)$")


def _match_bilet_header(text: str) -> tuple[int, str] | None:
    for pattern in (_BILET_HEADER_RE, _NUM_BILET_HEADER_RE):
        m = pattern.match(text)
        if m:
            return int(m.group(1)), (m.group(2) or "").strip()
    return None


def _match_ticket_start(text: str, bilet_mode: bool) -> tuple[int, str] | None:
    bilet_match = _match_bilet_header(text)
    if bilet_match is not None:
        return bilet_match

    # Егер құжатта кемінде 2 "Билет N" тақырыбы болса, ішіндегі "1.", "2." қосымша сұрақтар
    # сол билеттің мәтіні ретінде сақталады.
    if bilet_mode:
        return None

    no_match = _NO_HEADER_RE.match(text)
    if no_match:
        return int(no_match.group(1)), (no_match.group(2) or "").strip()

    num_match = _NUM_DOT_PAREN_RE.match(text)
    if num_match:
        return int(num_match.group(1)), (num_match.group(2) or "").strip()

    return None


def parse_tickets_docx(file_path: str, deck_id: str | None = None) -> list[dict]:
    """
    .docx файлынан тек билет нөмірін, сұрақ мәтінін және суреттерін оқиды.
    Жауап нұсқалары мен дұрыс жауапты іздемейді; жалғасқан абзацтарды
    ағымдағы билеттің сұрақ мәтініне қосады.
    """
    doc = Document(file_path)
    target_deck_id = deck_id or str(uuid.uuid4())
    paragraphs = list(_iter_body_paragraphs(doc.element.body, doc))

    bilet_header_count = sum(
        1 for p in paragraphs if _match_bilet_header(p.text.strip()) is not None
    )
    bilet_mode = bilet_header_count >= 2

    tickets: list[dict] = []
    pending_images: list[str] = []
    has_active_ticket = False
    current_number: int | None = None
    current_lines: list[str] = []
    current_images: list[str] = []

    def flush_current_ticket() -> None:
        nonlocal has_active_ticket, current_number
        if not has_active_ticket:
            return
        question_text = "\n".join(current_lines).strip()
        if question_text or current_images:
            tickets.append(
                {
                    "ticket_number": current_number,
                    "question_text": question_text,
                    "image_url": current_images[0] if current_images else None,
                    "images": current_images.copy(),
                }
            )
        has_active_ticket = False
        current_number = None
        current_lines.clear()
        current_images.clear()

    for paragraph in paragraphs:
        text = paragraph.text.strip()
        para_images = _extract_paragraph_images(paragraph, doc, target_deck_id)

        if not text and not para_images:
            continue

        if not text and para_images:
            if has_active_ticket:
                current_images.extend(para_images)
            else:
                pending_images.extend(para_images)
            continue

        matched = _match_ticket_start(text, bilet_mode)
        if matched is not None:
            flush_current_ticket()
            ticket_num, remainder = matched
            has_active_ticket = True
            current_number = ticket_num
            if pending_images:
                current_images.extend(pending_images)
                pending_images.clear()
            if para_images:
                current_images.extend(para_images)
            if remainder:
                current_lines.append(remainder)
            continue

        # Жалғасқан абзац: тек белсенді билет ашылғаннан кейін қосылады
        if has_active_ticket:
            if para_images:
                current_images.extend(para_images)
            current_lines.append(text)
        elif para_images:
            pending_images.extend(para_images)

    flush_current_ticket()
    total_imgs = sum(len(t["images"]) for t in tickets)
    logger.info("Parsed %d tickets, %d images", len(tickets), total_imgs)
    return tickets
