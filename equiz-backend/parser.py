import logging
import re
import uuid
from typing import Iterator
from docx import Document
from docx.text.paragraph import Paragraph
import storage

logger = logging.getLogger("equiz.parser")

# Word XML кеңістіктері мен тегтері
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_W_P = f"{{{_W_NS}}}p"
_W_TBL = f"{{{_W_NS}}}tbl"
_W_TR = f"{{{_W_NS}}}tr"
_W_TC = f"{{{_W_NS}}}tc"
_W_SDT = f"{{{_W_NS}}}sdt"
_W_SDT_CONTENT = f"{{{_W_NS}}}sdtContent"

# Суреттерге арналған XML тегтер мен атрибуттар
_BLIP_TAG = "{http://schemas.openxmlformats.org/drawingml/2006/main}blip"
_VML_IMAGEDATA_TAG = "{urn:schemas-microsoft-com:vml}imagedata"

_R_EMBED = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
_R_LINK = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}link"
_R_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_R_PICT = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}pict"
_O_RELID = "{urn:schemas-microsoft-com:office:office}relid"

_MC_ALT_CONTENT = "{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent"
_MC_CHOICE = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Choice"
_MC_FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"

# Platonus / Univer стиліндегі тегтерді (соның ішінде теру қателерін: <quetion>, <variaht>, ,variant>, <variant ) тану
_Q_TAG_RE = re.compile(r"^\s*[<,]\s*que[a-z]*on\s*[>\s]?\s*(.*)", re.IGNORECASE)
_V_TAG_RE = re.compile(r"^\s*[<,]\s*var[a-z]*nt\s*[>\s]?\s*(.*)", re.IGNORECASE)

# Нүктемен нөмірленген сұрақтар ("1. ...", "154. ...") мен бөлім тақырыптарын ("1 Қаржының мәні...") ажырату
_DOT_NUMBERED_Q_RE = re.compile(r"^\d+[\.\)]\s*(.*)")
_SECTION_HEADER_RE = re.compile(r"^\d+\s+[А-ЯӘІҢҒҮҰҚӨҺA-Z]")


def _run_is_marked(run) -> bool:
    """Мәтін бөлігі (run) қалың шрифтпен, маркермен немесе түспен ерекшеленгенін тексереді."""
    if run.bold:
        return True
    if run.font.highlight_color is not None:
        return True
    if run.font.color is not None and run.font.color.rgb is not None:
        rgb_hex = str(run.font.color.rgb).upper()
        # Қара ("000000") және ақ ("FFFFFF") түстерді ерекшелеу деп санамаймыз
        if rgb_hex not in ("FFFFFF", "000000"):
            return True
    return False


def _iter_body_paragraphs(container_elem, doc: Document) -> Iterator[Paragraph]:
    """
    Құжат денесіндегі барлық блоктарды (w:p параграфтар, w:tbl кестелердің
    жолдары мен ұяшықтары, кірістірілген кестелер және w:sdt контент блоктары)
    нақты құжат ретімен (document order) қайтарады.
    Біріктірілген ұяшықтарды (gridSpan/vMerge) қайталамай, әр w:tc элементін бір рет оқиды.
    """
    for child in container_elem:
        tag = child.tag
        if tag == _W_P:
            yield Paragraph(child, doc)
        elif tag == _W_TBL:
            for tr in child:
                if tr.tag != _W_TR:
                    continue
                for tc in tr:
                    if tc.tag != _W_TC:
                        continue
                    yield from _iter_body_paragraphs(tc, doc)
        elif tag == _W_SDT:
            for sub in child:
                if sub.tag == _W_SDT_CONTENT:
                    yield from _iter_body_paragraphs(sub, doc)


def _collect_image_rids(elem) -> list[str]:
    """
    Параграф XML ағашынан барлық сурет relationship ID-лерін жинайды:
    - a:blip (wp:inline, wp:anchor қалқымалы суреттер, wpg:wgp топталған фигуралар, wps:txbx мәтін өрістері)
    - v:imagedata (ескі VML фигуралар мен суреттер)
    mc:AlternateContent ішінде mc:Choice сурет берсе, mc:Fallback дубликатын өткізіп жібереді.
    """
    rids: list[str] = []
    tag = elem.tag

    if tag == _BLIP_TAG:
        r_id = elem.get(_R_EMBED) or elem.get(_R_LINK)
        if r_id:
            rids.append(r_id)
        return rids

    if tag == _VML_IMAGEDATA_TAG:
        r_id = elem.get(_R_ID) or elem.get(_R_PICT) or elem.get(_O_RELID)
        if r_id:
            rids.append(r_id)
        return rids

    if tag == _MC_ALT_CONTENT:
        choice_rids: list[str] = []
        fallback_rids: list[str] = []
        for child in elem:
            if child.tag == _MC_CHOICE:
                for sub in child:
                    choice_rids.extend(_collect_image_rids(sub))
            elif child.tag == _MC_FALLBACK:
                for sub in child:
                    fallback_rids.extend(_collect_image_rids(sub))
        rids.extend(choice_rids if choice_rids else fallback_rids)
        return rids

    for child in elem:
        rids.extend(_collect_image_rids(child))
    return rids


def _resolve_image_part(doc: Document, r_id: str):
    """Relationship ID арқылы құжат ішіндегі сурет бөлігін табады."""
    part = doc.part.related_parts.get(r_id)
    if part is not None:
        return part
    rel = doc.part.rels.get(r_id)
    if rel is not None and not getattr(rel, "is_external", False):
        return getattr(rel, "target_part", None)
    return None


def _extract_paragraph_images(paragraph: Paragraph, doc: Document, deck_id: str) -> list[str]:
    """Параграф ішіндегі барлық суреттерді WEBP-ке сығымдап, қоймаға (R2 / жергілікті) жүктейді."""
    urls: list[str] = []
    for r_id in _collect_image_rids(paragraph._element):
        img_part = _resolve_image_part(doc, r_id)
        if img_part is None:
            continue
        content_type = getattr(img_part, "content_type", "unknown")
        try:
            webp_bytes = storage.compress_image_to_webp(img_part.blob)
            key = f"decks/{deck_id}/images/{uuid.uuid4().hex}.webp"
            urls.append(storage.upload_bytes(webp_bytes, key, "image/webp"))
        except Exception as exc:
            logger.warning(
                "Skipping unconvertible embedded image (rId=%s, content_type=%s): %s",
                r_id,
                content_type,
                exc,
            )
            continue
    return urls


def parse_universal_equiz(file_path: str, deck_id: str | None = None) -> list[dict]:
    """
    Әмбебап eQuiz парсері. Мына форматтарды қолдайды:
    1) Стандартты нөмірленген тесттер (1. Сұрақ ... A) ... B) ... Дұрыс жауап: A немесе қалың шрифт)
    2) Кесте ішінде орналасқан сұрақтар мен суреттер
    3) <question> / <variant> тегтерімен берілген тесттер (бірінші <variant> дұрыс жауап ретінде алынады)
    """
    doc = Document(file_path)
    target_deck_id = deck_id or str(uuid.uuid4())
    quiz_data: list[dict] = []

    pending_images: list[str] = []
    has_active_question: bool = False
    current_is_numbered: bool = False
    current_is_tag_mode: bool = False
    current_question_text: list[str] = []
    current_question_images: list[str] = []
    current_options: dict[str, str] = {}
    current_correct: str | None = None
    current_bold_correct: list[str] = []

    def save_current_question() -> None:
        nonlocal has_active_question, current_is_numbered, current_is_tag_mode
        nonlocal current_question_text, current_question_images
        nonlocal current_options, current_correct, current_bold_correct

        if (current_question_text or current_question_images) and len(current_options) >= 2:
            correct_keys: list[str] = []
            if current_correct and current_correct in current_options:
                correct_keys.append(current_correct)
            if 0 < len(current_bold_correct) < len(current_options):
                for k in current_bold_correct:
                    if k in current_options and k not in correct_keys:
                        correct_keys.append(k)

            quiz_data.append({
                "item_type": "mcq",
                "points": 1,
                "payload": {
                    "question": "\n".join(current_question_text).strip(),
                    "images": current_question_images.copy(),
                    "options": current_options.copy(),
                    "correct_keys": correct_keys,
                },
            })

        has_active_question = False
        current_is_numbered = False
        current_is_tag_mode = False
        current_question_text.clear()
        current_question_images.clear()
        current_options.clear()
        current_correct = None
        current_bold_correct.clear()

    for paragraph in _iter_body_paragraphs(doc.element.body, doc):
        raw_text = paragraph.text
        text = raw_text.strip()
        para_images = _extract_paragraph_images(paragraph, doc, target_deck_id)

        if not text and not para_images:
            continue

        # Тек суреттен тұратын параграф / кесте ұяшығы
        if not text and para_images:
            if len(current_options) > 0:
                save_current_question()
                pending_images.extend(para_images)
            elif not has_active_question:
                pending_images.extend(para_images)
            else:
                current_question_images.extend(para_images)
            continue

        # 0. <question> және <variant> тег форматын тексеру
        q_tag_match = _Q_TAG_RE.match(text)
        if q_tag_match:
            if len(current_options) > 0 or has_active_question:
                save_current_question()
            if pending_images:
                current_question_images.extend(pending_images)
                pending_images.clear()
            if para_images:
                current_question_images.extend(para_images)
            has_active_question = True
            current_is_tag_mode = True
            q_body = q_tag_match.group(1).strip()
            if q_body:
                current_question_text.append(q_body)
            continue

        v_tag_match = _V_TAG_RE.match(text)
        if v_tag_match:
            if len(current_options) == 0 and pending_images:
                current_question_images.extend(pending_images)
                pending_images.clear()
                has_active_question = True

            opt_idx = len(current_options)
            if opt_idx < 26:
                letter = chr(ord("A") + opt_idx)
                opt_text = v_tag_match.group(1).strip()
                current_options[letter] = opt_text
                # <variant> форматында бірінші нұсқа ("A") әрқашан дұрыс жауап болып есептеледі
                if opt_idx == 0 and not current_correct:
                    current_correct = letter
            continue

        # 1. "Дұрыс жауап:" жолын анықтау (сұрақ блогын аяқтайды)
        if text.lower().startswith("дұрыс жауап"):
            if len(current_options) > 0:
                raw_ans = text.split(":", 1)[-1].strip().upper()
                cyr_map = str.maketrans("АВСДЕ", "ABCDE")
                ans = raw_ans.translate(cyr_map)
                if len(ans) >= 1 and ans[0] in "ABCDE":
                    current_correct = ans[0]
                save_current_question()
            if para_images:
                pending_images.extend(para_images)
            continue

        # Кириллица мен латын әріптерін нормализациялау (мысалы, А) -> A), Д) -> D))
        norm_text = text
        for cyr, lat in zip("АВСДЕТР", "ABCDETP"):
            norm_text = norm_text.replace(cyr + ")", lat + ")")

        # 2. Жолдың "A) B) C) D) E)" жауап нұсқалары екенін тексеру
        is_option_line = bool(re.search(r"(?:^|\s)[A-E]\)", norm_text))

        if is_option_line:
            if len(current_options) == 0 and pending_images:
                current_question_images.extend(pending_images)
                pending_images.clear()
                has_active_question = True

            lead_ws = len(raw_text) - len(raw_text.lstrip())
            run_spans: list[tuple[int, int, str, bool]] = []
            cursor = 0
            for run in paragraph.runs:
                r_len = len(run.text)
                if r_len > 0:
                    run_spans.append(
                        (cursor - lead_ws, cursor + r_len - lead_ws, run.text, _run_is_marked(run))
                    )
                    cursor += r_len

            if "A)" not in norm_text and bool(re.search(r"(?:^|\s)B\)", norm_text)) and len(current_options) == 0:
                parts = re.split(r"\s*B\)", norm_text, maxsplit=1)
                current_options["A"] = parts[0].strip()
                norm_text = "B)" + parts[1]

            matches = list(re.finditer(r"([A-E])\)", norm_text))
            if matches:
                for i in range(len(matches)):
                    letter = matches[i].group(1)
                    opt_start = matches[i].start()
                    start_idx = matches[i].end()
                    end_idx = matches[i + 1].start() if i + 1 < len(matches) else len(norm_text)
                    opt_text = norm_text[start_idx:end_idx].strip()

                    if opt_text.endswith("*") or opt_text.endswith("+"):
                        opt_text = opt_text[:-1].rstrip()
                        if letter not in current_bold_correct:
                            current_bold_correct.append(letter)

                    current_options[letter] = opt_text

                    for r_start, r_end, r_txt, marked in run_spans:
                        if marked and r_end > opt_start and r_start < end_idx:
                            ov_start = max(0, opt_start - r_start)
                            ov_end = min(len(r_txt), end_idx - r_start)
                            if r_txt[ov_start:ov_end].strip():
                                if letter not in current_bold_correct:
                                    current_bold_correct.append(letter)
                                break
            continue

        # 3. Сұрақ мәтіні басталды
        if len(current_options) > 0:
            save_current_question()

        dot_match = _DOT_NUMBERED_Q_RE.match(text)
        if dot_match:
            clean_text = dot_match.group(1).strip()
            if len(current_options) == 0 and not current_is_numbered and not current_is_tag_mode:
                current_question_text.clear()
            if pending_images:
                current_question_images.extend(pending_images)
                pending_images.clear()
            if para_images:
                current_question_images.extend(para_images)
            has_active_question = True
            current_is_numbered = True
            if clean_text:
                current_question_text.append(clean_text)
        else:
            # Бөлім тақырыбы ("1 Қаржының мәні...", "2 Қаржы жүйесі") сұрақ мәтініне қосылмауы керек
            if _SECTION_HEADER_RE.match(text) and not has_active_question:
                continue
            if pending_images:
                current_question_images.extend(pending_images)
                pending_images.clear()
            if para_images:
                current_question_images.extend(para_images)
            has_active_question = True
            current_question_text.append(text)

    save_current_question()
    return quiz_data