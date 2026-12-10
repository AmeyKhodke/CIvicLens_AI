"""AI Complaint Categorization, Department Routing, and Priority Assessment Service (SRS FR #7)."""
import json
import logging
import re
from typing import Optional, Tuple

logger = logging.getLogger(__name__)

COMPLAINT_TAXONOMY = [
    ("Water Supply & Drainage", "Public Works & Water", [
        "water", "pipe", "leak", "leakage", "drinking water", "tap", "drain", "drainage", "sewage", "gutter", "overflow", "tanker", "contaminated water", "पाणी", "गळती", "नाला",
    ]),
    ("Roads & Infrastructure", "Engineering & PWD", [
        "road", "pothole", "potholes", "street", "bridge", "footpath", "pavement", "traffic", "signal", "street light", "streetlight", "culvert", "रस्ता", "खड्डे", "पूल",
    ]),
    ("Sanitation & Waste", "Municipal Health & Sanitation", [
        "garbage", "trash", "waste", "dump", "sweeping", "cleaning", "sanitation", "mosquito", "hygiene", "toilet", "odor", "smell", "कचरा", "स्वच्छता",
    ]),
    ("Electricity & Power", "Energy & Power Dept", [
        "electricity", "power", "outage", "blackout", "transformer", "voltage", "pole", "wire", "spark", "meter", "light pole", "वीज", "खांब",
    ]),
    ("Public Health & Medical", "Department of Public Health", [
        "hospital", "clinic", "doctor", "medicine", "ambulance", "vaccine", "dengue", "malaria", "health center", "patient", "रुग्णालय", "आरोग्य",
    ]),
    ("Welfare & Schemes", "Social Welfare & Civil Supplies", [
        "ration", "pension", "scheme", "yojana", "subsidy", "beneficiary", "aadhaar", "card", "scholarship", "grant", "योजना", "रेशन", "लाभार्थी",
    ]),
    ("Education & Schools", "Department of Education", [
        "school", "teacher", "classroom", "college", "scholarship", "library", "midday meal", "शाळा", "शिक्षण",
    ]),
    ("Public Safety & Encroachment", "Law & Urban Enforcement", [
        "encroachment", "illegal", "construction", "noise", "harassment", "theft", "safety", "stray", "hazard", "अतिक्रमण", "सुरक्षा",
    ]),
]

URGENT_CRITICAL_WORDS = [
    "fire", "collapse", "collapsed", "flood", "flooding", "electrocution", "sparking", "burst",
    "emergency", "accident", "contaminated", "life-threatening", "hospital", "dead", "danger",
]
HIGH_PRIORITY_WORDS = [
    "no water", "outage", "blackout", "blocked", "overflow", "severe", "urgent", "days", "week",
    "broken", "leaking", "damaged", "pothole", "dark", "uncollected",
]


def classify_complaint_lexical(title: str, description: str = "") -> Tuple[str, str, str]:
    """Deterministic word-based categorization returning (category, department, priority)."""
    text = f"{title} {description}".lower()

    best_cat = "Public Service"
    best_dept = "General Administration"
    best_hits = 0

    for cat, dept, terms in COMPLAINT_TAXONOMY:
        hits = 0
        for term in terms:
            if any(ord(c) > 255 for c in term):
                hits += text.count(term)
            else:
                hits += len(re.findall(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])", text))
        if hits > best_hits:
            best_hits = hits
            best_cat = cat
            best_dept = dept

    if any(w in text for w in URGENT_CRITICAL_WORDS):
        priority = "critical"
    elif any(w in text for w in HIGH_PRIORITY_WORDS):
        priority = "high"
    else:
        priority = "medium"

    return best_cat, best_dept, priority


async def auto_categorize_complaint(
    title: str,
    description: str = "",
    requested_category: Optional[str] = "auto",
    requested_department: Optional[str] = "auto",
    requested_priority: Optional[str] = "auto",
) -> Tuple[str, str, str]:
    """Automatically categorize complaint text via lexical signals + LLM semantic refinement."""
    lex_cat, lex_dept, lex_prio = classify_complaint_lexical(title, description)

    need_cat = not requested_category or requested_category.strip().lower() in ("auto", "")
    need_dept = not requested_department or requested_department.strip().lower() in ("auto", "")
    need_prio = not requested_priority or requested_priority.strip().lower() in ("auto", "")

    final_cat = lex_cat if need_cat else requested_category.strip()
    final_dept = lex_dept if need_dept else requested_department.strip()
    final_prio = lex_prio if need_prio else requested_priority.strip().lower()
    if final_prio not in ("low", "medium", "high", "critical"):
        final_prio = lex_prio

    if need_cat or need_dept:
        try:
            from app.services.summarization_service import _call_llm

            categories = ", ".join(c for c, _, _ in COMPLAINT_TAXONOMY)
            sys_prompt = (
                "You are a municipal civic grievance classifier. "
                f"Categorize the complaint into ONE category (prefer: [{categories}, 'Public Service']), "
                "assign the responsible municipal department, and assess priority ('low', 'medium', 'high', or 'critical'). "
                "Respond ONLY in JSON: {\"category\": \"...\", \"department\": \"...\", \"priority\": \"...\"}."
            )
            usr_prompt = f"Title: {title}\nDescription: {description or 'N/A'}"
            raw = await _call_llm(sys_prompt, usr_prompt)
            clean = raw.strip()
            if clean.startswith("```json"):
                clean = clean[7:]
            elif clean.startswith("```"):
                clean = clean[3:]
            if clean.endswith("```"):
                clean = clean[:-3]
            parsed = json.loads(clean.strip())

            # Prefer lexical category if lexical already matched strongly; otherwise use LLM category
            if need_cat and lex_cat == "Public Service" and parsed.get("category"):
                final_cat = str(parsed["category"]).strip()[:120]
            if need_dept and lex_dept == "General Administration" and parsed.get("department"):
                final_dept = str(parsed["department"]).strip()[:200]
            if need_prio and parsed.get("priority") in ("low", "medium", "high", "critical"):
                final_prio = str(parsed["priority"]).strip().lower()
        except Exception as exc:
            logger.debug(f"Complaint LLM categorization fallback used: {exc}")

    return final_cat, final_dept, final_prio
