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
_W_TXBX_CONTENT = f"{{{_W_NS}}}txbxContent"
_W_DEL = f"{{{_W_NS}}}del"

# Суреттерге арналған XML тегтер мен атрибуттар
_BLIP_TAG = "{http://schemas.openxmlformats.org/drawingml/2006/main}blip"
_SVG_BLIP_TAG = "{http://schemas.microsoft.com/office/drawing/2016/SVG/main}svgBlip"
_VML_IMAGEDATA_TAG = "{urn:schemas-microsoft-com:vml}imagedata"
_VML_FILL_TAG = "{urn:schemas-microsoft-com:vml}fill"

_R_EMBED = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
_R_LINK = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}link"
_R_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_R_PICT = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}pict"
_O_RELID = "{urn:schemas-microsoft-com:office:office}relid"

_MC_ALT_CONTENT = "{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent"
_MC_CHOICE = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Choice"
_MC_FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"

# Platonus / Univer стиліндегі тегтер (соның ішінде теру қателері: <quetion>, <variaht>, ,variant>, question>)
_Q_TAG_RE = re.compile(r"^\s*(?:[<,]\s*que[a-z]*on\s*[>\s]?|que[a-z]*on\s*>)\s*(.*)", re.IGNORECASE)
_V_TAG_RE = re.compile(r"^\s*[<,]\s*var[a-z]*nt\s*[>\s]?\s*(.*)", re.IGNORECASE)
_INLINE_V_SPLIT_RE = re.compile(r"(?=[<,]\s*var[a-z]*nt\s*>)", re.IGNORECASE)
_OPT_THEN_V_TAG_RE = re.compile(
    r"((?:^|\s)[АаБбВвСсДдЕеAaBbCcDdEe]\))\s*[<,]\s*var[a-z]*nt\s*>",
    re.IGNORECASE,
)

# Нүктемен нөмірленген сұрақтар ("1. ...", "154. ...") мен бөлім/деңгей тақырыптарын ажырату
_DOT_NUMBERED_Q_RE = re.compile(r"^\d+[\.\)]\s*(.*)")
_SECTION_HEADER_RE = re.compile(r"^\d+\s+[А-ЯӘІҢҒҮҰҚӨҺA-Z]")
_LEVEL_HEADER_RE = re.compile(r"^(?:Қиын|Орташа|Жеңіл)\s+деңгей\b", re.IGNORECASE)

# Кирилл (Unicode) және латын нұсқа әріптерін A-E форматына келтіру
_OPT_LETTER_MAP = {
    "\u0410": "A", "\u0430": "A", "A": "A", "a": "A",  # А, а
    "\u0411": "B", "\u0431": "B",                      # Б, б
    "\u0412": "B", "\u0432": "B", "B": "B", "b": "B",  # В, в
    "\u0421": "C", "\u0441": "C", "C": "C", "c": "C",  # С, с
    "\u0414": "D", "\u0434": "D", "D": "D", "d": "D",  # Д, д
    "\u0415": "E", "\u0435": "E", "E": "E", "e": "E",  # Е, е
}

_OPT_MARKER_RE = re.compile(
    r"(^|\s)([\u0410\u0430\u0411\u0431\u0412\u0432\u0421\u0441\u0414\u0434\u0415\u0435A-Ea-e])\)"
)
_ANSWER_CYR_MAP = str.maketrans("АБВСДЕГ", "ABBCDEF")


def _parse_answer_keys(raw_ans: str, available_options: dict[str, str]) -> list[str]:
    """
    'Дұрыс жауап:' жолынан бір немесе бірнеше жауап әріптерін таниды:
    мысалы: 'A', 'A, C', 'A C', 'А, В', 'A;C', 'A, B, D', 'AC'.
    """
    translated = raw_ans.strip().upper().translate(_ANSWER_CYR_MAP)
    if not translated:
        return []

    tokens = [
        tok.strip(").:-–—*+[]\"'«»")
        for tok in re.split(r"[\s,;+/|]+", translated)
        if tok.strip(").:-–—*+[]\"'«»")
    ]

    extracted: list[str] = []
    for tok in tokens:
        if len(tok) == 1 and "A" <= tok <= "Z":
            if tok in available_options and tok not in extracted:
                extracted.append(tok)

    if extracted:
        return extracted

    # 'AC' немесе 'ABC' сияқты бос орынсыз жазылған жағдай
    first_tok = tokens[0] if tokens else ""
    if first_tok and all("A" <= ch <= "Z" for ch in first_tok) and len(first_tok) <= len(available_options):
        for ch in first_tok:
            if ch in available_options and ch not in extracted:
                extracted.append(ch)
        if extracted:
            return extracted

    if len(translated) >= 1 and translated[0] in available_options:
        return [translated[0]]
    return []


def _normalize_option_letters(text: str) -> str:
    """Тек жол басындағы немесе бос орыннан кейінгі нұсқа әріптерін (а), б), с), д), е) -> A)-E)) ауыстырады."""
    return _OPT_MARKER_RE.sub(
        lambda m: f"{m.group(1)}{_OPT_LETTER_MAP[m.group(2)]})",
        text,
    )


def _next_available_letter(options: dict[str, str], preferred: str | None = None) -> str:
    """Нұсқа әрпі бос болса соны, бос болмаса (аралас форматта) келесі бос A-Z әрпін қайтарады."""
    if preferred and preferred not in options:
        return preferred
    for i in range(26):
        candidate = chr(ord("A") + i)
        if candidate not in options:
            return candidate
    return preferred or "Z"


def _run_is_marked(run) -> bool:
    """Мәтін бөлігі (run) қалың шрифтпен, маркермен немесе түспен ерекшеленгенін тексереді."""
    if run.bold:
        return True
    if run.font.highlight_color is not None:
        return True
    if run.font.color is not None and run.font.color.rgb is not None:
        rgb_hex = str(run.font.color.rgb).upper()
        if rgb_hex not in ("FFFFFF", "000000"):
            return True
    return False


def _iter_body_paragraphs(container_elem, doc: Document) -> Iterator[Paragraph]:
    """
    Құжат денесіндегі барлық блоктарды (w:p параграфтар, w:tbl кестелердің
    жолдары мен ұяшықтары, кірістірілген кестелер, w:sdt контент блоктары
    және w:txbxContent мәтін өрістері) нақты құжат ретімен қайтарады.
    """
    for child in container_elem:
        tag = child.tag
        if tag == _W_P:
            yield Paragraph(child, doc)
            for txbx in child.iter(_W_TXBX_CONTENT):
                yield from _iter_body_paragraphs(txbx, doc)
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
    """Параграф XML ағашынан барлық сурет relationship ID-лерін жинайды (мәтін өрістерін қайталамайды)."""
    rids: list[str] = []
    tag = elem.tag

    if tag in (_W_DEL, _W_TXBX_CONTENT):
        return rids

    if tag in (_BLIP_TAG, _SVG_BLIP_TAG):
        r_id = elem.get(_R_EMBED) or elem.get(_R_LINK)
        if r_id:
            rids.append(r_id)
            return rids

    if tag in (_VML_IMAGEDATA_TAG, _VML_FILL_TAG):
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


def _resolve_image_part(doc: Document, r_id: str, paragraph: Paragraph | None = None):
    """Relationship ID арқылы құжат ішіндегі сурет бөлігін табады."""
    parts_to_check = [doc.part]
    if paragraph is not None and getattr(paragraph, "part", None) is not None:
        if paragraph.part is not doc.part:
            parts_to_check.insert(0, paragraph.part)

    for owner_part in parts_to_check:
        part = owner_part.related_parts.get(r_id)
        if part is not None:
            return part
        rel = owner_part.rels.get(r_id)
        if rel is not None and not getattr(rel, "is_external", False):
            target = getattr(rel, "target_part", None)
            if target is not None:
                return target
    return None


def _extract_paragraph_images(paragraph: Paragraph, doc: Document, deck_id: str) -> list[str]:
    """Параграф ішіндегі барлық суреттерді WEBP-ке сығымдап, қоймаға (R2 / жергілікті) жүктейді."""
    urls: list[str] = []
    for r_id in _collect_image_rids(paragraph._element):
        img_part = _resolve_image_part(doc, r_id, paragraph=paragraph)
        if img_part is None:
            continue
        content_type = getattr(img_part, "content_type", "unknown")
        raw_blob = img_part.blob
        try:
            webp_bytes = storage.compress_image_to_webp(raw_blob)
            key = f"decks/{deck_id}/images/{uuid.uuid4().hex}.webp"
            urls.append(storage.upload_bytes(webp_bytes, key, "image/webp"))
        except Exception as exc:
            if (content_type == "image/svg+xml" or storage.is_svg_bytes(raw_blob)) and len(
                raw_blob
            ) <= storage.MAX_R2_OBJECT_BYTES:
                try:
                    key = f"decks/{deck_id}/images/{uuid.uuid4().hex}.svg"
                    urls.append(storage.upload_bytes(raw_blob, key, "image/svg+xml"))
                    continue
                except Exception:
                    pass
            print(
                f"[eQuiz Parser] Image error (rId={r_id}, content_type={content_type}): {type(exc).__name__}: {exc}",
                flush=True,
            )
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
    1) Стандартты нөмірленген тесттер (A)-E) және а)-е), Дұрыс жауап: A немесе қалың/түсті шрифт)
    2) Кесте ішінде орналасқан сұрақтар мен суреттер
    3) <question> / question> / <variant> тегтері (соның ішінде бір жолға жабысқан <variant> нұсқалары)
    """
    doc = Document(file_path)
    target_deck_id = deck_id or str(uuid.uuid4())
    quiz_data: list[dict] = []

    pending_images: list[str] = []
    post_option_images: list[str] = []
    has_active_question: bool = False
    current_is_numbered: bool = False
    current_is_tag_mode: bool = False
    current_question_text: list[str] = []
    current_question_images: list[str] = []
    current_options: dict[str, str] = {}
    current_correct_keys: list[str] = []
    current_bold_correct: list[str] = []

    def save_current_question() -> None:
        nonlocal has_active_question, current_is_numbered, current_is_tag_mode
        nonlocal current_question_text, current_question_images
        nonlocal current_options, current_correct_keys, current_bold_correct

        if (current_question_text or current_question_images) and len(current_options) >= 2:
            correct_keys: list[str] = []
            for k in current_correct_keys:
                if k in current_options and k not in correct_keys:
                    correct_keys.append(k)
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
        current_correct_keys.clear()
        current_bold_correct.clear()

    def flush_post_option_images_to_pending() -> None:
        if post_option_images:
            pending_images.extend(post_option_images)
            post_option_images.clear()

    for paragraph in _iter_body_paragraphs(doc.element.body, doc):
        raw_text = paragraph.text
        text = raw_text.strip()
        para_images = _extract_paragraph_images(paragraph, doc, target_deck_id)

        if not text and not para_images:
            continue

        # Тек суреттен тұратын параграф / кесте ұяшығы
        if not text and para_images:
            if len(current_options) > 0:
                post_option_images.extend(para_images)
            elif not has_active_question:
                pending_images.extend(para_images)
            else:
                current_question_images.extend(para_images)
            continue

        # "д) <variant>..." түріндегі артық тегті тазалау және бір жолдағы <variant> тегтерін бөлу
        cleaned_text = _OPT_THEN_V_TAG_RE.sub(r"\1 ", text)
        segments = [seg.strip() for seg in _INLINE_V_SPLIT_RE.split(cleaned_text) if seg.strip()]

        for seg_idx, seg_text in enumerate(segments):
            seg_images = para_images if seg_idx == 0 else []

            # "Қиын деңгей • 4 сұрақ" сияқты деңгей тақырыптарын өткізіп жіберу
            if _LEVEL_HEADER_RE.match(seg_text):
                if len(current_options) > 0:
                    save_current_question()
                flush_post_option_images_to_pending()
                if seg_images:
                    pending_images.extend(seg_images)
                continue

            # 0. <question> / question> және <variant> тег форматын тексеру
            q_tag_match = _Q_TAG_RE.match(seg_text)
            if q_tag_match:
                if len(current_options) > 0 or has_active_question:
                    save_current_question()
                flush_post_option_images_to_pending()
                if pending_images:
                    current_question_images.extend(pending_images)
                    pending_images.clear()
                if seg_images:
                    current_question_images.extend(seg_images)
                has_active_question = True
                current_is_tag_mode = True
                q_body = q_tag_match.group(1).strip()
                if q_body:
                    current_question_text.append(q_body)
                continue

            v_tag_match = _V_TAG_RE.match(seg_text)
            if v_tag_match:
                if post_option_images:
                    current_question_images.extend(post_option_images)
                    post_option_images.clear()
                if len(current_options) == 0 and pending_images:
                    current_question_images.extend(pending_images)
                    pending_images.clear()
                    has_active_question = True
                if seg_images:
                    current_question_images.extend(seg_images)
                    has_active_question = True

                letter = _next_available_letter(current_options)
                opt_text = v_tag_match.group(1).strip()
                if opt_text.endswith("*") or opt_text.endswith("+"):
                    opt_text = opt_text[:-1].rstrip()
                    if letter not in current_bold_correct:
                        current_bold_correct.append(letter)
                current_options[letter] = opt_text
                # <variant> форматында бірінші нұсқа ("A") әдепкі дұрыс жауап болып есептеледі
                if len(current_options) == 1 and not current_correct_keys and not current_bold_correct:
                    current_correct_keys.append(letter)
                continue

            # 1. "Дұрыс жауап:" жолын анықтау (сұрақ блогын аяқтайды; A, C / A C / А, В / A;C қолдайды)
            if seg_text.lower().startswith("дұрыс жауап"):
                if len(current_options) > 0:
                    if post_option_images:
                        current_question_images.extend(post_option_images)
                        post_option_images.clear()
                    if ":" in seg_text:
                        raw_ans = seg_text.split(":", 1)[-1]
                    else:
                        raw_ans = re.sub(
                            r"^дұрыс\s+жауап\w*\s*[:\-–—]?\s*",
                            "",
                            seg_text,
                            flags=re.IGNORECASE,
                        )
                    parsed_keys = _parse_answer_keys(raw_ans, current_options)
                    if parsed_keys:
                        current_correct_keys = parsed_keys
                    save_current_question()
                flush_post_option_images_to_pending()
                if seg_images:
                    pending_images.extend(seg_images)
                continue

            # Кириллица мен кіші латын әріптерін нормализациялау (а) -> A), б) -> B), д) -> D))
            norm_text = _normalize_option_letters(seg_text)

            # 2. Жолдың "A) B) C) D) E)" жауап нұсқалары екенін тексеру
            is_option_line = bool(re.search(r"(?:^|\s)[A-E]\)", norm_text))

            if is_option_line:
                matches_preview = list(re.finditer(r"(?:^|\s)([A-E])\)", norm_text))
                if post_option_images:
                    first_letter = matches_preview[0].group(1) if matches_preview else None
                    if first_letter and first_letter in current_options:
                        save_current_question()
                        flush_post_option_images_to_pending()
                    else:
                        current_question_images.extend(post_option_images)
                        post_option_images.clear()

                if len(current_options) == 0 and pending_images:
                    current_question_images.extend(pending_images)
                    pending_images.clear()
                    has_active_question = True
                if seg_images:
                    current_question_images.extend(seg_images)
                    has_active_question = True

                run_spans: list[tuple[int, int, str, bool]] = []
                if seg_idx == 0:
                    lead_ws = len(raw_text) - len(raw_text.lstrip())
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

                matches = list(re.finditer(r"(?:^|\s)([A-E])\)", norm_text))
                if matches:
                    for i in range(len(matches)):
                        raw_letter = matches[i].group(1)
                        letter = _next_available_letter(current_options, preferred=raw_letter)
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
            flush_post_option_images_to_pending()

            dot_match = _DOT_NUMBERED_Q_RE.match(seg_text)
            if dot_match:
                clean_text = dot_match.group(1).strip()
                if len(current_options) == 0 and not current_is_numbered and not current_is_tag_mode:
                    current_question_text.clear()
                if pending_images:
                    current_question_images.extend(pending_images)
                    pending_images.clear()
                if seg_images:
                    current_question_images.extend(seg_images)
                has_active_question = True
                current_is_numbered = True
                if clean_text:
                    current_question_text.append(clean_text)
            else:
                if _SECTION_HEADER_RE.match(seg_text) and not has_active_question:
                    continue
                if pending_images:
                    current_question_images.extend(pending_images)
                    pending_images.clear()
                if seg_images:
                    current_question_images.extend(seg_images)
                has_active_question = True
                current_question_text.append(seg_text)

    save_current_question()
    total_imgs = sum(len(q["payload"].get("images", [])) for q in quiz_data)
    print(f"[eQuiz Parser] Parsed {len(quiz_data)} questions, {total_imgs} images", flush=True)
    return quiz_data