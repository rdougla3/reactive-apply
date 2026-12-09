"""Two-stage local recruitment email classifier (< 5 MB RAM, 0 GPU):
Stage 1: `JustAJobApp/jobseeker-analytics`-style deterministic ATS domain, subject, and phrase rules.
Stage 2: Calibrated CPU linear log-odds scorer with uncertain-band tie-break flag for Workers AI.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from email.utils import parseaddr

ATS_DOMAINS = {
    "greenhouse.io",
    "greenhouse-mail.io",
    "lever.co",
    "hire.lever.co",
    "ashbyhq.com",
    "myworkday.com",
    "myworkdayjobs.com",
    "icims.com",
    "smartrecruiters.com",
    "workablemail.com",
    "bamboohr.com",
    "jobvite.com",
    "recruitee.com",
    "teamtailor.com",
}

ASSESSMENT_DOMAINS = {
    "hackerrank.com",
    "hackerrankforwork.com",
    "codesignal.com",
    "codility.com",
    "coderpad.io",
    "karat.io",
    "karat.com",
    "qualified.io",
}

NOISE_PATTERNS = re.compile(
    r"\b(?:job alert|jobs you may like|recommended jobs|new jobs matching|daily job digest|"
    r"unsubscribe from job|weekly digest|password reset|verification code|two-factor)\b",
    re.IGNORECASE,
)

RECEIPT_PATTERNS = re.compile(
    r"(?:thank(?:s| you) for (?:applying|your application|submitting your application|your interest)|"
    r"we(?:'ve| have) received your application|application (?:received|submitted|confirmation)|"
    r"confirming receipt of your application)",
    re.IGNORECASE,
)

REJECTION_PATTERNS = re.compile(
    r"(?:unfortunately[, ]+we (?:will not|won't|are unable|have decided not)|"
    r"decided to (?:move forward|proceed) with other candidates|"
    r"not (?:be )?moving forward with your (?:application|candidacy)|"
    r"regret to inform you|position has been filled|"
    r"after careful consideration[, ]+we (?:will not|have decided not))",
    re.IGNORECASE,
)

CHALLENGE_PATTERNS = re.compile(
    r"(?:coding (?:challenge|assessment|exercise|test)|technical assessment|take-home (?:assignment|challenge|project)|"
    r"online assessment|hackerrank|codesignal|codility|complete (?:the|our|your) assessment)",
    re.IGNORECASE,
)

INTERVIEW_PATTERNS = re.compile(
    r"(?:invite you to (?:an )?interview|schedule (?:an |your )?(?:technical |onsite |virtual |panel )?interview|"
    r"interview invitation|availability for an interview|select a time for your interview)",
    re.IGNORECASE,
)

PRESCREEN_PATTERNS = re.compile(
    r"(?:introductory (?:call|chat)|recruiter (?:screen|call|chat)|phone screen|pre-screen(?:ing)?|"
    r"initial (?:chat|conversation|screen)|15-minute (?:chat|call)|30-minute (?:chat|call)|"
    r"like to connect regarding your application|next steps (?:in|for) your application)",
    re.IGNORECASE,
)

COMPANY_SUBJECT_PATTERNS = [
    re.compile(r"thank(?:s| you) for applying to ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?)(?:[!.,|]| -|$)", re.IGNORECASE),
    re.compile(r"your application (?:to|at|with) ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?)(?:[!.,|]| for | -|$)", re.IGNORECASE),
    re.compile(r"application for (?P<role>[^-|]{3,60}?) at (?P<company>[A-Z0-9][A-Za-z0-9 .,&'-]{1,50})(?:[!.,|]|$)", re.IGNORECASE),
    re.compile(r"update (?:on|regarding) your ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?) application", re.IGNORECASE),
    re.compile(r"interview (?:with|at) ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?)(?:[!.,|:]|$)", re.IGNORECASE),
]

# Lightweight Stage-2 CPU feature weights for messages without a rigid ATS phrase match.
CLASS_FEATURE_WEIGHTS: dict[str, dict[str, float]] = {
    "application_received": {
        "received": 1.6,
        "submitted": 1.5,
        "applying": 1.8,
        "reviewing": 1.2,
        "application": 0.9,
        "team will review": 2.0,
    },
    "rejection": {
        "unfortunately": 2.4,
        "other candidates": 2.8,
        "not moving forward": 3.0,
        "wish you the best": 2.1,
        "future opportunities": 1.9,
        "regret": 2.3,
    },
    "coding_challenge": {
        "assessment": 2.5,
        "challenge": 2.1,
        "hackerrank": 3.0,
        "codesignal": 3.0,
        "codility": 3.0,
        "take-home": 2.7,
        "test link": 2.0,
    },
    "interview_invite": {
        "interview": 2.3,
        "calendly": 2.1,
        "availability": 1.8,
        "hiring manager": 1.7,
        "panel": 1.5,
        "schedule": 1.4,
    },
    "pre_screen": {
        "phone screen": 2.8,
        "pre-screen": 2.8,
        "quick chat": 2.2,
        "recruiter": 1.5,
        "introductory": 2.1,
        "questionnaire": 1.9,
    },
    "ignore": {
        "unsubscribe": 1.2,
        "newsletter": 2.5,
        "marketing": 2.2,
        "sale": 2.0,
        "invoice": 2.4,
    },
}


@dataclass(frozen=True)
class ClassificationResult:
    classification: str  # application_received | rejection | pre_screen | coding_challenge | interview_invite | ignore
    detected_company: str | None
    detected_role: str | None
    sender_domain: str
    summary: str | None
    confidence: int
    needs_tiebreak: bool


def extract_sender_info(from_header: str) -> tuple[str, str]:
    display_name, email_addr = parseaddr(from_header or "")
    domain = email_addr.split("@", 1)[1].lower().strip() if "@" in email_addr else ""
    cleaned_display = re.sub(r"\s*(?:careers|recruiting|talent|jobs|hiring|team|no-reply)\s*$", "", display_name, flags=re.I).strip(" \"'-")
    return cleaned_display, domain


def _is_domain_in(domain: str, candidates: set[str]) -> bool:
    return any(domain == cand or domain.endswith(f".{cand}") for cand in candidates)


def _extract_company_and_role(
    subject: str,
    sender_display: str,
    sender_domain: str,
    known_companies: list[str],
    body_sample: str = "",
) -> tuple[str | None, str | None]:
    role: str | None = None
    company: str | None = None

    for pattern in COMPANY_SUBJECT_PATTERNS:
        match = pattern.search(subject)
        if not match:
            continue
        group_dict = match.groupdict()
        if "company" in group_dict and group_dict["company"]:
            company = group_dict["company"].strip()
            role = group_dict.get("role", "").strip() or None
            break
        company = match.group(1).strip()
        break

    # Match against user's known tracked companies across subject, non-ATS sender domain, or body before guessing a person's display name.
    if not company and known_companies:
        subj_lower = subject.lower()
        dom_root = sender_domain.split(".")[0].lower() if sender_domain and not _is_domain_in(sender_domain, ATS_DOMAINS | ASSESSMENT_DOMAINS) else ""
        body_lower = body_sample[:1000].lower()
        for known in known_companies:
            if not known:
                continue
            k_low = known.lower()
            k_slug = re.sub(r"[^a-z0-9]+", "", k_low)
            if k_low in subj_lower or (dom_root and k_slug and dom_root == k_slug) or k_low in body_lower:
                company = known
                break

    if not company and sender_display and not re.search(r"workday|greenhouse|lever|ashby|no-?reply", sender_display, re.I):
        # Only use display name when it doesn't look like a two-word personal name on a corporate domain
        if _is_domain_in(sender_domain, ATS_DOMAINS) or not sender_domain:
            company = sender_display[:120]

    if not company and sender_domain and not _is_domain_in(sender_domain, ATS_DOMAINS | ASSESSMENT_DOMAINS):
        root = sender_domain.split(".")[0]
        if root and root not in {"gmail", "yahoo", "outlook", "hotmail", "mail"}:
            company = root.capitalize()

    return company, role


def _build_action_summary(classification: str, subject: str) -> str:
    clean_subj = re.sub(r"\s+", " ", subject).strip()[:120]
    labels = {
        "application_received": "Application confirmation received",
        "rejection": "Application closed (not selected)",
        "coding_challenge": "Assessment / coding challenge requested",
        "interview_invite": "Interview invitation received",
        "pre_screen": "Recruiter pre-screen / inquiry received",
    }
    prefix = labels.get(classification, "Update")
    return f"{prefix} — {clean_subj}" if clean_subj else prefix


def classify_recruitment_email(
    *,
    from_header: str,
    subject: str,
    body_text: str,
    known_companies: list[str] | None = None,
) -> ClassificationResult:
    """Classifies an email in memory without retaining `body_text`."""
    known = known_companies or []
    sender_display, sender_domain = extract_sender_info(from_header)
    window = f"{subject}\n{body_text[:3500]}"

    if NOISE_PATTERNS.search(subject):
        return ClassificationResult("ignore", None, None, sender_domain, None, 98, False)

    company, role = _extract_company_and_role(subject, sender_display, sender_domain, known, body_text)
    from_ats = _is_domain_in(sender_domain, ATS_DOMAINS)
    from_assessment = _is_domain_in(sender_domain, ASSESSMENT_DOMAINS)

    # Stage 1: High-precision deterministic ATS & phrase rules
    if REJECTION_PATTERNS.search(window):
        return ClassificationResult(
            "rejection",
            company,
            role,
            sender_domain,
            _build_action_summary("rejection", subject),
            95,
            False,
        )

    if from_assessment or CHALLENGE_PATTERNS.search(window):
        return ClassificationResult(
            "coding_challenge",
            company,
            role,
            sender_domain,
            _build_action_summary("coding_challenge", subject),
            94 if from_assessment else 89,
            False,
        )

    if INTERVIEW_PATTERNS.search(window):
        return ClassificationResult(
            "interview_invite",
            company,
            role,
            sender_domain,
            _build_action_summary("interview_invite", subject),
            91,
            False,
        )

    if PRESCREEN_PATTERNS.search(window):
        return ClassificationResult(
            "pre_screen",
            company,
            role,
            sender_domain,
            _build_action_summary("pre_screen", subject),
            88,
            False,
        )

    if RECEIPT_PATTERNS.search(window):
        return ClassificationResult(
            "application_received",
            company,
            role,
            sender_domain,
            _build_action_summary("application_received", subject),
            93 if from_ats else 86,
            False,
        )

    # Stage 2: Lightweight CPU linear log-odds scoring
    lower_window = window.lower()
    logits: dict[str, float] = {label: (0.4 if (from_ats and label != "ignore") else 0.0) for label in CLASS_FEATURE_WEIGHTS}
    logits["ignore"] += 1.1  # Prior against false positives on random personal mail

    for label, features in CLASS_FEATURE_WEIGHTS.items():
        for phrase, weight in features.items():
            if phrase in lower_window:
                logits[label] += weight

    max_logit = max(logits.values())
    exps = {k: math.exp(v - max_logit) for k, v in logits.items()}
    denom = sum(exps.values()) or 1.0
    probs = {k: v / denom for k, v in exps.items()}

    best_label = max(probs, key=lambda k: probs[k])
    confidence = int(round(probs[best_label] * 100))

    mentions_known = any(k.lower() in lower_window for k in known if len(k) >= 3)
    recruitment_context = from_ats or mentions_known or ("application" in lower_window) or ("candidacy" in lower_window)

    if best_label == "ignore" and not recruitment_context:
        return ClassificationResult("ignore", None, None, sender_domain, None, confidence, False)

    needs_tiebreak = recruitment_context and (35 <= confidence < 78 or best_label == "ignore")
    summary = None if best_label == "ignore" else _build_action_summary(best_label, subject)
    return ClassificationResult(best_label, company, role, sender_domain, summary, confidence, needs_tiebreak)
