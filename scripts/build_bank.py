#!/usr/bin/env python3
"""Build data/bank.json from the user-provided question workbook.

The workbook is not stored in the repo. Pass its path as the first argument.
Questions, options, answers and explanations are copied from the workbook.
Nothing is invented. A question is pending only when the answer letter cannot
be read safely.
"""
import difflib
import json
import re
import sys
import unicodedata
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
TYPE_MAP = {"单选题": "single", "多选题": "multiple", "判断题": "judge"}
SHEETS = ["使用说明", "单选题库", "多选题库", "判断题库", "押题试卷"]


def col_row(ref):
    match = re.match(r"([A-Z]+)(\d+)", ref)
    return match.group(1), int(match.group(2))


def read_sheet(book, path):
    root = ET.fromstring(book.read(path))
    rows = {}
    for row in root.findall("m:sheetData/m:row", NS):
        for cell in row.findall("m:c", NS):
            ref = cell.get("r")
            col, index = col_row(ref)
            inline = cell.find("m:is", NS)
            value = cell.find("m:v", NS)
            if inline is not None:
                text = "".join(inline.itertext())
            elif value is not None and value.text is not None:
                text = value.text
            else:
                text = ""
            rows.setdefault(index, {})[col] = text
    return rows


def parse_letters(raw):
    text = (raw or "").strip().upper().replace("，", "、").replace(",", "、").replace(" ", "")
    if not text:
        return []
    if "、" in text:
        parts = [part.strip() for part in text.split("、") if part.strip()]
    elif re.fullmatch(r"[A-F]+", text) and len(text) > 1:
        parts = list(text)
    else:
        parts = [text]
    return parts


def loose(value):
    text = unicodedata.normalize("NFKC", value or "")
    text = re.sub(r"(?i)<br\s*/?>", "", text)
    text = re.sub(r"\s+", "", text)
    text = text.replace("℃", "C").replace("°C", "C").replace("°", "")
    text = text.replace("㎡", "m2").replace("m²", "m2")
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]+", "", text)


def load_rows(path):
    book = zipfile.ZipFile(path)
    parsed = []
    for index, name in enumerate(SHEETS, 1):
        if name == "使用说明":
            continue
        rows = read_sheet(book, f"xl/worksheets/sheet{index}.xml")
        for number in sorted(key for key in rows if key > 1):
            record = rows[number]
            options = [record.get(col, "").strip() for col in "EFGHIJ"]
            while options and not options[-1]:
                options.pop()
            letters = parse_letters(record.get("K", ""))
            kind = record.get("C", "").strip()
            stem = record.get("D", "")
            valid = (
                kind in TYPE_MAP
                and bool(stem.strip())
                and len(options) >= 2
                and bool(letters)
                and len(set(letters)) == len(letters)
                and all(re.fullmatch(r"[A-F]", letter) and ord(letter) - 65 < len(options) for letter in letters)
            )
            if kind in ("单选题", "判断题") and len(letters) != 1:
                valid = False
            if kind == "多选题" and len(letters) < 2:
                valid = False
            parsed.append({
                "sheet": name,
                "seq": int(float(record.get("A") or 0)),
                "code": record.get("B", "").strip(),
                "type_raw": kind,
                "stem": stem,
                "options": options,
                "letters": letters,
                "answer_text": record.get("L", "").strip(),
                "explain": record.get("M", "").strip(),
                "scoreable": valid,
            })
    return parsed


def legacy_map(rows):
    old_path = Path(__file__).resolve().parents[1] / "data" / "questions.json"
    old = json.loads(old_path.read_text(encoding="utf-8"))["questions"]
    singles = [row for row in rows if row["sheet"] == "单选题库"]
    mapping = {}
    unmapped = []
    for question in old:
        best = None
        score = 0
        for row in singles:
            ratio = difflib.SequenceMatcher(None, loose(question["question"]), loose(row["stem"])).ratio()
            if ratio > score:
                score = ratio
                best = row
        if score >= 0.92 and best:
            mapping[question["id"]] = {"id": best["code"], "score": round(score, 4)}
        else:
            unmapped.append({
                "id": question["id"],
                "score": round(score, 4),
                "oldStem": question.get("question", ""),
                "closestId": best["code"] if best else "",
                "closestStem": best["stem"] if best else "",
                "reason": "旧题干与新题库差异较大，未自动对应，避免把错题记到另一道题上。",
            })
    return mapping, unmapped


def best_comp(row, comp):
    best = None
    stem_score = 0
    option_score = 0
    for other in comp:
        if other["type_raw"] != row["type_raw"]:
            continue
        stem_ratio = 1.0 if row["stem"] == other["stem"] else difflib.SequenceMatcher(None, loose(row["stem"]), loose(other["stem"])).ratio()
        option_ratio = difflib.SequenceMatcher(
            None,
            "|".join(loose(opt) for opt in row["options"]),
            "|".join(loose(opt) for opt in other["options"]),
        ).ratio()
        if stem_ratio > stem_score or (stem_ratio == stem_score and option_ratio > option_score):
            stem_score = stem_ratio
            option_score = option_ratio
            best = other
    return best, stem_score, option_score


def cosmetic_options(pred, comp):
    if len(pred["options"]) != len(comp["options"]) or pred["letters"] != comp["letters"]:
        return False
    return all(loose(a) == loose(b) for a, b in zip(pred["options"], comp["options"]))


def relate(rows):
    comp = [row for row in rows if row["sheet"] != "押题试卷"]
    pred = [row for row in rows if row["sheet"] == "押题试卷"]
    raw_index = defaultdict(list)
    loose_index = defaultdict(list)
    for row in comp:
        raw_index[(row["type_raw"], row["stem"], tuple(row["options"]))].append(row)
        loose_index[(row["type_raw"], loose(row["stem"]), tuple(loose(opt) for opt in row["options"]), tuple(row["letters"]))].append(row)
    exact, cosmetic, normalized, near = [], [], [], []
    used = set()
    for row in pred:
        key = (row["type_raw"], row["stem"], tuple(row["options"]))
        if key in raw_index:
            exact.append((row, raw_index[key][0]))
            used.add(row["code"])
    for row in pred:
        if row["code"] in used:
            continue
        same_stem = [other for other in comp if other["type_raw"] == row["type_raw"] and other["stem"] == row["stem"]]
        if not same_stem:
            continue
        other = max(same_stem, key=lambda item: difflib.SequenceMatcher(None, "|".join(loose(opt) for opt in row["options"]), "|".join(loose(opt) for opt in item["options"])).ratio())
        if cosmetic_options(row, other):
            cosmetic.append((row, other))
        else:
            ratio = difflib.SequenceMatcher(None, "|".join(loose(opt) for opt in row["options"]), "|".join(loose(opt) for opt in other["options"])).ratio()
            near.append((row, other, 1.0, ratio))
        used.add(row["code"])
    for row in pred:
        if row["code"] in used:
            continue
        loose_key = (row["type_raw"], loose(row["stem"]), tuple(loose(opt) for opt in row["options"]), tuple(row["letters"]))
        if loose_key in loose_index:
            normalized.append((row, loose_index[loose_key][0]))
            used.add(row["code"])
            continue
        other, stem_score, option_score = best_comp(row, comp)
        if other and stem_score >= 0.96 and (option_score >= 0.88 or abs(len(row["options"]) - len(other["options"])) <= 1):
            near.append((row, other, stem_score, option_score))
            used.add(row["code"])
    return exact, cosmetic, normalized, near


def clip(text, limit=48):
    text = re.sub(r"\s+", " ", text or "").strip()
    return text if len(text) <= limit else text[:limit] + "…"


def visible_piece(text):
    return clip(re.sub(r"\s+", "", text or ""), 24)


def stem_changes(left, right):
    if left == right:
        return ""
    changes = []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, left, right).get_opcodes():
        if tag == "equal":
            continue
        before = visible_piece(left[i1:i2])
        after = visible_piece(right[j1:j2])
        if not before and not after:
            continue
        if before and after:
            changes.append(f"押题「{before}」与综合题库「{after}」不同")
        elif after:
            changes.append(f"综合题库多出「{after}」")
        else:
            changes.append(f"押题多出「{before}」")
        if len(changes) == 3:
            break
    return "题干差异：" + "；".join(changes) if changes else ""


def near_note(pred, comp):
    parts = []
    if pred["stem"] == comp["stem"]:
        parts.append("题干原文相同")
    else:
        parts.append("题干高度相近，但原文不完全相同")
        changed = stem_changes(pred["stem"], comp["stem"])
        if changed:
            parts.append(changed)
    diffs = []
    shared = min(len(pred["options"]), len(comp["options"]))
    for index in range(shared):
        if pred["options"][index] != comp["options"][index]:
            letter = chr(65 + index)
            diffs.append(f"选项{letter}：押题「{clip(pred['options'][index])}」，综合题库「{clip(comp['options'][index])}」")
    if len(comp["options"]) > len(pred["options"]):
        extra = comp["options"][len(pred["options"]):]
        labels = "、".join(chr(65 + len(pred["options"]) + i) for i in range(len(extra)))
        diffs.append("综合题库多出选项" + labels + "：" + "、".join(f"「{clip(item)}」" for item in extra))
    if len(pred["options"]) > len(comp["options"]):
        extra = pred["options"][len(comp["options"]):]
        labels = "、".join(chr(65 + len(comp["options"]) + i) for i in range(len(extra)))
        diffs.append("押题多出选项" + labels + "：" + "、".join(f"「{clip(item)}」" for item in extra))
    if diffs:
        parts.append("；".join(diffs))
    else:
        parts.append("选项原文没有逐字差异")
    if pred["letters"] == comp["letters"]:
        parts.append("答案字母相同：" + "、".join(pred["letters"]))
    else:
        parts.append(f"答案字母不同：押题 {'、'.join(pred['letters'])}，综合题库 {'、'.join(comp['letters'])}")
    parts.append("两题分开作答、分开统计，只在页面注明近似关系")
    return "。".join(parts) + "。"


def build(path):
    rows = load_rows(path)
    if len({row["code"] for row in rows}) != len(rows):
        raise SystemExit("题目编号重复")
    exact, cosmetic, normalized, near = relate(rows)
    by_code = {row["code"]: row for row in rows}
    same = defaultdict(list)
    near_of = {}
    notes = {}
    canonical = {}
    relation = {}
    for row in rows:
        canonical[row["code"]] = row["code"]
        relation[row["code"]] = "unique"
    for pred, comp in exact:
        canonical[pred["code"]] = comp["code"]
        relation[pred["code"]] = "exact"
        same[comp["code"]].append(pred["code"])
        notes[pred["code"]] = f"与综合题库 {comp['code']} 题型、题干、选项完全相同，掌握量记在同一道题上。"
    for pred, comp in cosmetic:
        canonical[pred["code"]] = comp["code"]
        relation[pred["code"]] = "cosmetic"
        same[comp["code"]].append(pred["code"])
        notes[pred["code"]] = "题干原文相同，选项只有标点、引号或温度符号写法不同。" + f"与综合题库 {comp['code']} 答案字母一致，掌握量记在同一道题上。页面仍显示各自原文。"
    for pred, comp in normalized:
        canonical[pred["code"]] = comp["code"]
        relation[pred["code"]] = "normalized"
        same[comp["code"]].append(pred["code"])
        notes[pred["code"]] = f"与综合题库 {comp['code']} 在去掉空白、标点和温度符号写法后相同，答案字母一致，掌握量记在同一道题上。页面仍显示各自原文。"
    near_public = []
    for pred, comp, stem_score, option_score in near:
        relation[pred["code"]] = "near"
        near_of[pred["code"]] = comp["code"]
        note = near_note(pred, comp)
        notes[pred["code"]] = note
        near_public.append({
            "predict": pred["code"],
            "bank": comp["code"],
            "stemScore": round(stem_score, 4),
            "optionScore": round(option_score, 4),
            "note": note,
        })
    legacy, unmapped = legacy_map(rows)
    legacy_by_new = defaultdict(list)
    for old_id, item in legacy.items():
        legacy_by_new[item["id"]].append(old_id)

    questions = []
    for row in rows:
        questions.append({
            "id": row["code"],
            "seq": row["seq"],
            "type": TYPE_MAP[row["type_raw"]],
            "typeLabel": row["type_raw"],
            "source": row["sheet"],
            "stem": row["stem"],
            "options": row["options"],
            "answer": row["letters"],
            "answerText": row["answer_text"],
            "explanation": row["explain"],
            "scoreable": row["scoreable"],
            "canonical": canonical[row["code"]],
            "relation": relation[row["code"]],
            "sameAs": same.get(row["code"], []),
            "nearId": near_of.get(row["code"], ""),
            "relationNote": notes.get(row["code"], ""),
            "legacyIds": legacy_by_new.get(row["code"], []),
        })

    counts = Counter(row["sheet"] for row in rows)
    predict_types = Counter(row["type_raw"] for row in rows if row["sheet"] == "押题试卷")
    no_explanation = [row["code"] for row in rows if not row["explain"]]
    pending = [row["code"] for row in rows if not row["scoreable"]]
    stem_same_option_diff = [
        item for item in near_public
        if by_code[item["predict"]]["stem"] == by_code[item["bank"]]["stem"]
    ]
    meta = {
        "release": "20261202-1",
        "sourceNote": "由用户提供并授权公开的题库工作簿导入。题目、选项、答案和解析均来自原表，没有增补。",
        "counts": {
            "single": counts["单选题库"],
            "multiple": counts["多选题库"],
            "judge": counts["判断题库"],
            "comprehensive": counts["单选题库"] + counts["多选题库"] + counts["判断题库"],
            "predict": counts["押题试卷"],
            "predictSingle": predict_types["单选题"],
            "predictMultiple": predict_types["多选题"],
            "predictJudge": predict_types["判断题"],
            "entries": len(rows),
            "exactRaw": len(exact),
            "cosmetic": len(cosmetic),
            "normalized": len(normalized),
            "near": len(near_public),
            "stemIdenticalOptionDiff": len(cosmetic) + len(stem_same_option_diff),
            "predictOnlyStrict": counts["押题试卷"] - len(exact) - len(cosmetic) - len(stem_same_option_diff),
            "pending": len(pending),
            "noExplanation": len(no_explanation),
            "noExplanationBySource": dict(Counter(by_code[code]["sheet"] for code in no_explanation)),
        },
        "noExplanationIds": no_explanation,
        "pendingIds": pending,
        "nearPairs": near_public,
        "legacyMap": {key: value["id"] for key, value in legacy.items()},
        "legacyUnmapped": unmapped,
        "rules": {
            "comprehensive": "综合题库只含单选题库、多选题库、判断题库，不把押题再加一次。",
            "exact": "题型、题干、选项原文完全相同的押题，与综合题库共用 canonical，掌握量只算一道。",
            "normalized": "去掉空白、标点、换行和温度符号后一致、且答案字母相同的押题，也共用 canonical。",
            "cosmetic": "题干原文相同、选项只差标点或符号的押题，与综合题库共用 canonical。",
            "near": "题干相同或高度相近、但选项用字或数量不同的题分开统计，并在题目上写明差异。",
        },
    }
    expected = {
        "single": 320,
        "multiple": 114,
        "judge": 215,
        "comprehensive": 649,
        "predict": 200,
        "predictSingle": 160,
        "predictMultiple": 40,
        "exactRaw": 77,
        "stemIdenticalOptionDiff": 13,
        "predictOnlyStrict": 110,
        "pending": 0,
        "noExplanation": 11,
    }
    for key, value in expected.items():
        if meta["counts"][key] != value:
            raise SystemExit(f"题量不符 {key}: {meta['counts'][key]} != {value}")
    if set(meta["counts"]["noExplanationBySource"]) != {"单选题库", "判断题库", "押题试卷"}:
        raise SystemExit(meta["counts"]["noExplanationBySource"])
    if meta["counts"]["noExplanationBySource"]["单选题库"] != 4 or meta["counts"]["noExplanationBySource"]["判断题库"] != 4 or meta["counts"]["noExplanationBySource"]["押题试卷"] != 3:
        raise SystemExit(meta["counts"]["noExplanationBySource"])
    return {"meta": meta, "questions": questions}


def main():
    source = Path(sys.argv[1])
    payload = build(source)
    root = Path(__file__).resolve().parents[1]
    target = root / "data" / "bank.json"
    target.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    summary = root / "data" / "bank-summary.json"
    summary.write_text(json.dumps(payload["meta"], ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(payload["meta"]["counts"], ensure_ascii=False, indent=2))
    print("questions", len(payload["questions"]), "bytes", target.stat().st_size)


if __name__ == "__main__":
    main()
