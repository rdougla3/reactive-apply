"""Two-stage local recruitment email classifier (< 5 MB RAM, 0 GPU):
Stage 1: `JustAJobApp/jobseeker-analytics`-style deterministic ATS domain, subject, and phrase rules.
Stage 2: Calibrated CPU linear log-odds scorer with mandatory recruitment-context gate and Workers AI tie-break flag.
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

GENERIC_MAIL_DOMAINS = {
    "gmail",
    "googlemail",
    "yahoo",
    "outlook",
    "hotmail",
    "icloud",
    "proton",
    "protonmail",
    "fastmail",
    "aol",
    "live",
    "msn",
    "mail",
}

MULTI_PART_PUBLIC_SUFFIXES = {
    "co.uk",
    "org.uk",
    "ac.uk",
    "com.au",
    "net.au",
    "org.au",
    "co.jp",
    "co.nz",
    "com.br",
    "co.in",
    "com.sg",
    "co.kr",
    "co.za",
    "com.mx",
}

MAIL_SUBDOMAIN_PREFIXES = {
    "mail",
    "email",
    "e",
    "news",
    "newsletter",
    "updates",
    "notify",
    "notifications",
    "alerts",
    "jobalerts",
    "jobs",
    "careers",
    "talent",
    "recruiting",
    "no-reply",
    "noreply",
    "accounts",
    "info",
    "hello",
    "support",
    "mg",
    "em",
}

NOISE_SUBJECT_PATTERNS = re.compile(
    r"(?:"
    r"\b(?:job alert|jobs you may like|recommended jobs|new jobs matching|daily job digest|"
    r"unsubscribe from job|weekly digest|password reset|verification code|two-factor|"
    r"security alert|new sign-in|sign-in attempt|work order|maintenance request|"
    r"auto-?payment|autopay|rent is (?:coming )?due|lease renewal|order confirmation|"
    r"shipping confirmation|invited to apply for|pre-?qualified|pre-?approved|"
    r"cash\s*back|mastercard|credit card|credit score)\b"
    r"|(?:\$\d+(?:\.\d{2})?\b[^\n]{0,40}\bfree\b)"
    r"|(?:\bup to \d+%\s*off\b|\b\d+%\s*off\b)"
    r")",
    re.IGNORECASE,
)

NEWSLETTER_SENDER_PATTERNS = re.compile(
    r"(?:^(?:newsletter|publications?|ama-publications|digest|deals|offers|promotions?|marketing)@|"
    r"\b(?:newsletter|publications)\b)",
    re.IGNORECASE,
)

NEWSLETTER_BODY_PATTERNS = re.compile(
    r"\b(?:your (?:weekly|monthly|daily) newsletter|view this (?:message|email) as a webpage|"
    r"you(?:'re| are) receiving this (?:email|message|newsletter) because of your (?:affiliation|membership|subscription))\b",
    re.IGNORECASE,
)

NON_JOB_TRANSACTIONAL_BODY_PATTERNS = re.compile(
    r"\b(?:maintenance (?:request|team)|work order request|pay rent|rent payments?|"
    r"automatic monthly payment|autopay setup|new sign-in (?:on|to your)|"
    r"google account data|cash\s*back mastercard|impact to your credit score)\b",
    re.IGNORECASE,
)

JOB_CONTEXT_PATTERNS = re.compile(
    r"\b(?:career|careers|recruiting|recruiter|hiring|talent|position|role|job|jobs|"
    r"candidate|candidacy|resume|cv|interview|interviews|phone screen|pre-screen|"
    r"technical screen|coding challenge|technical assessment|take-home|offer)\b",
    re.IGNORECASE,
)

RECRUITER_SENDER_PATTERNS = re.compile(
    r"\b(?:recruiting|recruiter|talent|careers|hiring|people\s*ops|hr)\b",
    re.IGNORECASE,
)

RECEIPT_SUBJECT_PATTERNS = re.compile(
    r"\b(?:application (?:received|submitted|confirmation)|thank(?:s| you) for applying|"
    r"we(?:'ve| have) received your application)\b",
    re.IGNORECASE,
)

RECEIPT_PATTERNS = re.compile(
    r"(?:thank(?:s| you) for (?:applying|your application|submitting your application)|"
    r"thank(?:s| you) for [^\n.!?]{0,90}\bby applying\b|"
    r"thank(?:s| you) for your interest in (?:joining|working|a (?:career|role|position)|our [A-Za-z0-9 /&,-]{2,50} (?:role|position|opening|team))|"
    r"we(?:'ve| have) received your application|"
    r"confirming receipt of your application|"
    r"(?:recruiting|hiring|talent) team (?:is reviewing|will review) your application|"
    r"\bapplication (?:received|submitted|confirmation)\b)",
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
    r"online assessment|hackerrank|codesignal|codility|complete (?:the|our|your) (?:coding |technical |online )?assessment)",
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
    r"like to connect regarding your application)",
    re.IGNORECASE,
)

ACTIVE_SCHEDULING_CTA_PATTERNS = re.compile(
    r"(?:(?:would like|love|happy|like) to (?:schedule|set up|arrange|connect|chat|speak)|"
    r"(?:schedule|book|pick|select) a (?:time|slot|call|chat|screen)|"
    r"share your availability|send (?:over )?your availability|"
    r"calendly\.com|goodtime\.io)",
    re.IGNORECASE,
)

COMPANY_SUBJECT_PATTERNS = [
    re.compile(
        r"^(?P<company>[A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?)\s+(?:Recruiting|Careers|Talent|Hiring)\s*[|–—-]\s*"
        r"Application (?:Received|Submitted|Confirmation)\s*[-–—:]\s*(?P<role>[^\n|]{3,100})$",
        re.IGNORECASE,
    ),
    re.compile(
        r"application for (?P<role>[^-|]{3,80}?) at (?P<company>[A-Z0-9][A-Za-z0-9 .,&'-]{1,50})(?:[!.,|]|$)",
        re.IGNORECASE,
    ),
    re.compile(r"thank(?:s| you) for applying to ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?)(?:[!.,|]| -|$)", re.IGNORECASE),
    re.compile(
        r"your application (?:to|at|with) ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?)(?:[!.,|]| for | -|$)",
        re.IGNORECASE,
    ),
    re.compile(r"update (?:on|regarding) your ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?) application", re.IGNORECASE),
    re.compile(r"interview (?:with|at) ([A-Z0-9][A-Za-z0-9 .,&'-]{1,50}?)(?:[!.,|:]|$)", re.IGNORECASE),
]

ROLE_SUBJECT_PATTERNS = [
    re.compile(
        r"\bApplication (?:Received|Submitted|Confirmation)\s*[-–—:]\s*(?P<role>[A-Z0-9][^\n|]{2,100})$",
        re.IGNORECASE,
    ),
    re.compile(
        r"\byour application for (?:the )?(?P<role>[A-Z0-9][A-Za-z0-9 /,()&'-]{2,90}?)(?:\s+(?:position|role|opening))?$",
        re.IGNORECASE,
    ),
]

ROLE_BODY_PATTERNS = [
    re.compile(
        r"(?:received your application|thank(?:s| you) for applying|applied) (?:to [A-Za-z0-9 .,&'-]{1,50} )?"
        r"for (?:the )?(?P<role>[A-Z0-9][A-Za-z0-9 /,()&'-]{2,90}?)\s+(?:position|role|opening)\b",
        re.IGNORECASE,
    ),
]

# Lightweight Stage-2 CPU feature weights for messages with verified recruitment context.
CLASS_FEATURE_WEIGHTS: dict[str, dict[str, float]] = {
    "application_received": {
        "application received": 2.6,
        "received your application": 2.8,
        "application submitted": 2.6,
        "submitting your application": 2.6,
        "applying": 1.8,
        "reviewing your application": 2.4,
        "review your application": 2.4,
        "hiring team": 1.8,
        "recruiting team": 1.8,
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
        "technical assessment": 2.8,
        "coding assessment": 2.8,
        "online assessment": 2.6,
        "coding challenge": 2.8,
        "hackerrank": 3.0,
        "codesignal": 3.0,
        "codility": 3.0,
        "take-home": 2.7,
        "assessment": 1.4,
    },
    "interview_invite": {
        "interview": 2.4,
        "calendly": 2.2,
        "hiring manager": 2.0,
        "interview panel": 2.2,
        "availability for": 1.5,
        "schedule a time": 1.6,
    },
    "pre_screen": {
        "phone screen": 2.8,
        "pre-screen": 2.8,
        "recruiter screen": 2.8,
        "quick chat": 2.2,
        "recruiter": 1.6,
        "introductory": 2.1,
        "questionnaire": 1.9,
    },
    "ignore": {
        "unsubscribe": 1.4,
        "newsletter": 2.8,
        "marketing": 2.2,
        "sale": 2.0,
        "invoice": 2.4,
        "security alert": 3.0,
        "maintenance": 2.8,
        "work order": 3.0,
        "autopay": 2.8,
        "credit card": 3.0,
        "cash back": 2.8,
    },
}

COMPILED_CLASS_FEATURES: dict[str, list[tuple[re.Pattern[str], float]]] = {
    label: [
        (re.compile(rf"\b{re.escape(phrase)}\b", re.IGNORECASE), weight)
        for phrase, weight in features.items()
    ]
    for label, features in CLASS_FEATURE_WEIGHTS.items()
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
    stage: str | None = None
    rule_id: str | None = None


def extract_sender_info(from_header: str) -> tuple[str, str, str]:
    display_name, email_addr = parseaddr(from_header or "")
    local_part, domain = ("", "")
    if "@" in email_addr:
        raw_local, raw_domain = email_addr.split("@", 1)
        local_part = raw_local.lower().strip()
        domain = raw_domain.lower().strip()
    cleaned_display = re.sub(
        r"\s*(?:careers|recruiting|talent|jobs|hiring|team|no-reply)\s*$",
        "",
        display_name,
        flags=re.I,
    ).strip(" \"'-")
    return cleaned_display, domain, local_part


def _is_domain_in(domain: str, candidates: set[str]) -> bool:
    return any(domain == cand or domain.endswith(f".{cand}") for cand in candidates)


def extract_registrable_domain_root(domain: str) -> str:
    clean = (domain or "").lower().strip().strip(".")
    if not clean or "." not in clean:
        return ""
    parts = [p for p in clean.split(".") if p]
    while len(parts) > 2 and parts[0] in MAIL_SUBDOMAIN_PREFIXES:
        parts = parts[1:]
    if len(parts) >= 3 and f"{parts[-2]}.{parts[-1]}" in MULTI_PART_PUBLIC_SUFFIXES:
        root = parts[-3]
    else:
        root = parts[-2]
    if len(root) <= 1 or root in GENERIC_MAIL_DOMAINS or root in MAIL_SUBDOMAIN_PREFIXES:
        return ""
    return root


def _clean_extracted_role(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = re.sub(r"\s+", " ", raw).strip(" \t\r\n-–—:|!.")
    return cleaned[:120] if len(cleaned) >= 3 else None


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
            role = _clean_extracted_role(group_dict.get("role"))
            break
        company = match.group(1).strip()
        break

    if not role:
        for pattern in ROLE_SUBJECT_PATTERNS:
            match = pattern.search(subject)
            if match:
                role = _clean_extracted_role(match.group("role"))
                if role:
                    break

    if not role and body_sample:
        for pattern in ROLE_BODY_PATTERNS:
            match = pattern.search(body_sample[:1500])
            if match:
                role = _clean_extracted_role(match.group("role"))
                if role:
                    break

    non_ats_domain = not _is_domain_in(sender_domain, ATS_DOMAINS | ASSESSMENT_DOMAINS)
    dom_root = extract_registrable_domain_root(sender_domain) if sender_domain and non_ats_domain else ""

    # Match against user's known tracked companies across subject, registrable sender domain, or body.
    if not company and known_companies:
        subj_lower = subject.lower()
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
        # Only use display name when from an ATS or when there is no sender domain to avoid personal names.
        if _is_domain_in(sender_domain, ATS_DOMAINS) or not sender_domain:
            company = sender_display[:120]

    if not company and dom_root:
        company = dom_root.capitalize()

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


def _has_recruitment_context(
    *,
    from_header: str,
    sender_local: str,
    window: str,
    from_ats: bool,
    from_assessment: bool,
    known_companies: list[str],
) -> bool:
    if from_ats or from_assessment:
        return True
    if RECRUITER_SENDER_PATTERNS.search(from_header) or RECRUITER_SENDER_PATTERNS.search(sender_local):
        return True
    has_job_terms = bool(JOB_CONTEXT_PATTERNS.search(window))
    if not has_job_terms:
        return False
    lower_window = window.lower()
    if any(k.lower() in lower_window for k in known_companies if len(k) >= 3):
        return True
    return bool(
        re.search(
            r"\b(?:your application|job application|applied (?:to|for)|candidacy|"
            r"recruiter|recruiting|hiring (?:team|manager)|talent acquisition|"
            r"interview(?:ing)? (?:with|for|at|invitation|schedule)|phone screen|pre-screen|"
            r"coding (?:challenge|assessment)|technical assessment|take-home)\b",
            window,
            re.IGNORECASE,
        )
    )


def classify_recruitment_email(
    *,
    from_header: str,
    subject: str,
    body_text: str,
    known_companies: list[str] | None = None,
    list_id: str = "",
) -> ClassificationResult:
    """Classifies an email in memory without retaining `body_text`."""
    known = known_companies or []
    sender_display, sender_domain, sender_local = extract_sender_info(from_header)
    from_ats = _is_domain_in(sender_domain, ATS_DOMAINS)
    from_assessment = _is_domain_in(sender_domain, ASSESSMENT_DOMAINS)
    window = f"{subject}\n{body_text[:3500]}"

    if NOISE_SUBJECT_PATTERNS.search(subject):
        return ClassificationResult("ignore", None, None, sender_domain, None, 98, False)

    if not from_ats and not from_assessment:
        is_mailing_list = bool((list_id or "").strip())
        is_newsletter = (
            is_mailing_list
            or bool(NEWSLETTER_SENDER_PATTERNS.search(from_header))
            or bool(NEWSLETTER_SENDER_PATTERNS.search(sender_local))
            or bool(NEWSLETTER_BODY_PATTERNS.search(body_text[:2000]))
        )
        if is_newsletter:
            return ClassificationResult("ignore", None, None, sender_domain, None, 97, False)
        if NON_JOB_TRANSACTIONAL_BODY_PATTERNS.search(window) and not RECRUITER_SENDER_PATTERNS.search(from_header):
            return ClassificationResult("ignore", None, None, sender_domain, None, 97, False)

    company, role = _extract_company_and_role(subject, sender_display, sender_domain, known, body_text)
    recruitment_context = _has_recruitment_context(
        from_header=from_header,
        sender_local=sender_local,
        window=window,
        from_ats=from_ats,
        from_assessment=from_assessment,
        known_companies=known,
    )

    # Stage 1: High-precision deterministic ATS & phrase rules
    if REJECTION_PATTERNS.search(window) and (recruitment_context or "application" in window.lower() or "candidacy" in window.lower()):
        return ClassificationResult(
            "rejection",
            company,
            role,
            sender_domain,
            _build_action_summary("rejection", subject),
            95,
            False,
            stage="ats_rule",
            rule_id="stage1_rejection",
        )

    if from_assessment or (CHALLENGE_PATTERNS.search(window) and recruitment_context):
        return ClassificationResult(
            "coding_challenge",
            company,
            role,
            sender_domain,
            _build_action_summary("coding_challenge", subject),
            94 if from_assessment else 89,
            False,
            stage="ats_rule",
            rule_id="stage1_assessment_domain" if from_assessment else "stage1_coding_challenge",
        )

    if INTERVIEW_PATTERNS.search(window) and recruitment_context:
        return ClassificationResult(
            "interview_invite",
            company,
            role,
            sender_domain,
            _build_action_summary("interview_invite", subject),
            91,
            False,
            stage="ats_rule",
            rule_id="stage1_interview_invite",
        )

    is_explicit_receipt_subject = bool(RECEIPT_SUBJECT_PATTERNS.search(subject))
    matches_receipt = bool(RECEIPT_PATTERNS.search(window)) and (from_ats or recruitment_context)
    matches_prescreen = bool(PRESCREEN_PATTERNS.search(window)) and recruitment_context
    has_scheduling_cta = bool(ACTIVE_SCHEDULING_CTA_PATTERNS.search(window))

    # Automated receipts often outline future hiring stages; prefer receipt unless a recruiter asks to schedule/connect.
    if matches_receipt and (is_explicit_receipt_subject or not (matches_prescreen and has_scheduling_cta)):
        return ClassificationResult(
            "application_received",
            company,
            role,
            sender_domain,
            _build_action_summary("application_received", subject),
            93 if from_ats else 86,
            False,
            stage="ats_rule",
            rule_id="stage1_application_received",
        )

    if matches_prescreen:
        return ClassificationResult(
            "pre_screen",
            company,
            role,
            sender_domain,
            _build_action_summary("pre_screen", subject),
            88,
            False,
            stage="ats_rule",
            rule_id="stage1_pre_screen",
        )

    # Stage 2: Lightweight CPU linear log-odds scoring — gated strictly on recruitment_context.
    if not recruitment_context:
        return ClassificationResult("ignore", None, None, sender_domain, None, 95, False)

    logits: dict[str, float] = {
        label: (0.6 if (from_ats and label != "ignore") else 0.0)
        for label in COMPILED_CLASS_FEATURES
    }
    logits["ignore"] += 1.8  # Strong prior against false positives on general mail

    for label, compiled_features in COMPILED_CLASS_FEATURES.items():
        for pattern, weight in compiled_features:
            if pattern.search(window):
                logits[label] += weight

    max_logit = max(logits.values())
    exps = {k: math.exp(v - max_logit) for k, v in logits.items()}
    denom = sum(exps.values()) or 1.0
    probs = {k: v / denom for k, v in exps.items()}

    best_label = max(probs, key=lambda k: probs[k])
    confidence = int(round(probs[best_label] * 100))

    needs_tiebreak = 45 <= confidence < 78 or best_label == "ignore"
    if best_label == "ignore":
        return ClassificationResult("ignore", None, None, sender_domain, None, confidence, needs_tiebreak)

    return ClassificationResult(
        best_label,
        company,
        role,
        sender_domain,
        _build_action_summary(best_label, subject),
        confidence,
        needs_tiebreak,
        stage="heuristic",
        rule_id=f"stage2_logodds_{best_label}",
    )
