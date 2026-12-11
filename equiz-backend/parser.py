import re
import uuid
from docx import Document
import storage

_BLIP_TAG = "{http://schemas.openxmlformats.org/drawingml/2006/main}blip"
_EMBED_ATTR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
_VML_IMAGEDATA_TAG = "{urn:schemas-microsoft-com:vml}imagedata"
_REL_ID_ATTR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_MC_ALT_CONTENT = "{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent"
_MC_CHOICE = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Choice"
_MC_FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"


def _run_is_marked(run) -> bool:
    if run.bold:
        return True
    if run.font.highlight_color is not None:
        return True
    if run.font.color is not None and run.font.color.rgb is not None:
        if str(run.font.color.rgb).upper() != "FFFFFF":
            return True
    return False


def _collect_image_rids(elem) -> list[str]:
    """
    Параграф XML-інен a:blip (r:embed) және v:imagedata (r:id) сурет сілтемелерін
    құжаттағы ретімен жинайды. mc:AlternateContent ішінде mc:Choice табылса,
    mc:Fallback дубликатын өткізіп жібереді.
    """
    rids: list[str] = []
    if elem.tag == _BLIP_TAG:
        r_id = elem.get(_EMBED_ATTR)
        if r_id:
            rids.append(r_id)
        return rids
    if elem.tag == _VML_IMAGEDATA_TAG:
        r_id = elem.get(_REL_ID_ATTR)
        if r_id:
            rids.append(r_id)
        return rids
    if elem.tag == _MC_ALT_CONTENT:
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


def _extract_paragraph_images(paragraph, doc: Document, deck_id: str) -> list[str]:
    urls: list[str] = []
    for r_id in _collect_image_rids(paragraph._element):
        if r_id not in doc.part.related_parts:
            continue
        blob = doc.part.related_parts[r_id].blob
        webp_bytes = storage.compress_image_to_webp(blob)
        key = f"decks/{deck_id}/images/{uuid.uuid4().hex}.webp"
        urls.append(storage.upload_bytes(webp_bytes, key, "image/webp"))
    return urls


def parse_universal_equiz(file_path: str, deck_id: str | None = None) -> list[dict]:
    doc = Document(file_path)
    target_deck_id = deck_id or str(uuid.uuid4())
    quiz_data: list[dict] = []

    pending_images: list[str] = []
    has_active_question: bool = False
    current_question_text: list[str] = []
    current_question_images: list[str] = []
    current_options: dict[str, str] = {}
    current_correct: str | None = None
    current_bold_correct: list[str] = []

    def save_current_question() -> None:
        nonlocal has_active_question, current_question_text, current_question_images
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
        current_question_text.clear()
        current_question_images.clear()
        current_options.clear()
        current_correct = None
        current_bold_correct.clear()

    for paragraph in doc.paragraphs:
        raw_text = paragraph.text
        text = raw_text.strip()
        para_images = _extract_paragraph_images(paragraph, doc, target_deck_id)
        if not text and not para_images:
            continue

        # Тек суреттен тұратын параграф:
        # - Егер алдыңғы сұрақтың нұсқалары жиналып қойған болса, ол сұрақты жауып,
        #   суретті КЕЛЕСІ сұраққа (pending_images) сақтаймыз.
        # - Егер белсенді сұрақ әлі басталмаған болса, pending_images буферіне қосамыз.
        # - Егер белсенді сұрақтың мәтіні жүріп жатса (нұсқаларға дейін), сол сұраққа тіркейміз.
        if not text and para_images:
            if len(current_options) > 0:
                save_current_question()
                pending_images.extend(para_images)
            elif not has_active_question:
                pending_images.extend(para_images)
            else:
                current_question_images.extend(para_images)
            continue

        # 1. Дұрыс жауапты анықтау (сұрақ блогын аяқтайды)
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

        # Кириллица мен латын әріптерін нормализациялау (Д -> D қосылды)
        norm_text = text
        for cyr, lat in zip("АВСДЕТР", "ABCDETP"):
            norm_text = norm_text.replace(cyr + ")", lat + ")")

        # 2. Жолдың "жауап нұсқалары" екенін тексеру
        is_option_line = bool(re.search(r"(?:^|\s)[A-E]\)", norm_text))

        if is_option_line:
            # Егер сұрақ мәтінсіз тек суреттен тұрса (pending_images -> current_question_images)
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
                    run_spans.append((cursor - lead_ws, cursor + r_len - lead_ws, run.text, _run_is_marked(run)))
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
                    # Нұсқа соңындағы маркерлерді (* немесе +) тексеру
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

        match = re.match(r"^\d+[\.\)]\s*(.*)", text)
        if match:
            clean_text = match.group(1).strip()
            if len(current_options) == 0:
                # Нөмірленген сұрақ алдындағы кездейсоқ тақырып мәтінін тазалаймыз,
                # бірақ осы сұрақтың үстінде тұрған суреттерді сақтап қаламыз.
                current_question_text.clear()
            if pending_images:
                current_question_images.extend(pending_images)
                pending_images.clear()
            if para_images:
                current_question_images.extend(para_images)
            has_active_question = True
            if clean_text:
                current_question_text.append(clean_text)
        else:
            if pending_images:
                current_question_images.extend(pending_images)
                pending_images.clear()
            if para_images:
                current_question_images.extend(para_images)
            has_active_question = True
            current_question_text.append(text)

    save_current_question()
    return quiz_data
