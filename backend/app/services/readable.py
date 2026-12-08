"""Texto legible para el analista: sin ids internos ni códigos en inglés.

Los agentes trabajan con identificadores (``adj_2025_04``, ``rf_ai_03``) y categorías en inglés
(``OWNER_COMPENSATION``). Un LLM a veces los copia en el memo o en el chat, incluso como marcadores
inexistentes (``{{adj_2025_01}}``). Este módulo, determinista, los reemplaza por nombres legibles y
convierte las citas a ids de ajustes o red flags en la cita real del documento que los respalda.
"""

from __future__ import annotations

import re
from typing import Mapping, Sequence, Union

from app.schemas.deal import EbitdaAdjustment, RedFlagItem, SourceCitation
from app.services.memo_renderer import CITATION_RE, format_cop_millions

UNVERIFIED = "⟦pendiente de verificar⟧"

CATEGORY_ES = {
    "OWNER_COMPENSATION": "compensación de socios",
    "RELATED_PARTY_RENT": "arriendo a vinculados",
    "NON_RECURRING_LEGAL": "gasto legal no recurrente",
    "PERSONAL_EXPENSES": "gastos personales de socios",
}
STATUS_ES = {"ACCEPTED": "aceptado", "REJECTED": "rechazado", "PENDING_REVIEW": "pendiente de revisión"}
CODE_ES = {
    "MUST_HAVE_FOR_IC": "imprescindible para Comité",
    "NICE_TO_HAVE": "deseable",
    "CRITICAL_DEALBREAKER": "crítico",
    "PENDING_REVIEW": "pendiente de revisión",
    "UNMAPPED": "sin clasificar",
    "MISSING_DATA": "dato faltante",
    **{k: v for k, v in CATEGORY_ES.items()},
}
_CODE_RE = re.compile(r"\b(" + "|".join(sorted(CODE_ES, key=len, reverse=True)) + r")\b")


def adjustment_label(adj: EbitdaAdjustment) -> str:
    sign = "+" if adj.amount_cop >= 0 else ""
    return f"«{adj.title}» ({sign}{format_cop_millions(adj.amount_cop)}, {STATUS_ES.get(adj.status, adj.status)})"


def repair_citations(
    markdown: str,
    citation_ids: set[str],
    adjustments: Sequence[EbitdaAdjustment] = (),
    red_flags: Sequence[RedFlagItem] = (),
) -> tuple[str, int]:
    """[[cite:x]] con id inexistente: si x es un ajuste o una red flag se usa la cita real que los respalda;
    si no, se marca «pendiente de verificar». Devuelve el texto y cuántas citas quedaron sin respaldo."""
    aliases: dict[str, str] = {a.id: a.citation.citation_id for a in adjustments}
    aliases.update({f.id: f.citations[0].citation_id for f in red_flags if f.citations})
    unverified = 0

    def _sub(match: re.Match) -> str:
        nonlocal unverified
        cid = match.group(1)
        if cid in citation_ids:
            return match.group(0)
        if cid in aliases and aliases[cid] in citation_ids:
            return f"[[cite:{aliases[cid]}]]"
        unverified += 1
        return UNVERIFIED

    text = CITATION_RE.sub(_sub, markdown).replace("⟦cita no verificada⟧", UNVERIFIED)
    return text, text.count(UNVERIFIED)


def humanize(markdown: str, adjustments: Sequence[EbitdaAdjustment] = (), red_flags: Sequence[RedFlagItem] = ()) -> str:
    """Reemplaza ids de ajustes/red flags y códigos internos por nombres en español."""
    adj_by_id: Mapping[str, EbitdaAdjustment] = {a.id: a for a in adjustments}
    flag_by_id: Mapping[str, RedFlagItem] = {f.id: f for f in red_flags}
    ids = sorted([*adj_by_id, *flag_by_id], key=len, reverse=True)
    text = markdown
    if ids:
        alternation = "|".join(re.escape(i) for i in ids)

        def label(item_id: str) -> str:
            if item_id in adj_by_id:
                adj = adj_by_id[item_id]
                return f"{adjustment_label(adj)} [[cite:{adj.citation.citation_id}]]"
            return f"«{flag_by_id[item_id].title}»"

        # Marcadores inventados por el LLM: {{adj_2025_01}}, ({{{adj_2025_01}}}), etc.
        text = re.sub(r"\(?\{{2,3}\s*(" + alternation + r")\s*\}{2,3}\)?", lambda m: label(m.group(1)), text)
        # Ids sueltos (en negrilla o no): **adj_2025_04** -> «Título» (...)
        text = re.sub(r"\*{0,2}\b(" + alternation + r")\b\*{0,2}", lambda m: label(m.group(1)), text)
        # Paréntesis que solo repetían la categoría tras el reemplazo: «...» (...) (OWNER_COMPENSATION)
        text = re.sub(r"(\[\[cite:[^\]]+\]\])\s*\((?:" + "|".join(CATEGORY_ES) + r"|OTHER)\)", r"\1", text)
    return _CODE_RE.sub(lambda m: CODE_ES[m.group(1)], text)


def readable(
    markdown: str,
    citations: Union[Mapping[str, SourceCitation], set],
    adjustments: Sequence[EbitdaAdjustment] = (),
    red_flags: Sequence[RedFlagItem] = (),
) -> str:
    """Humaniza y repara citas en un solo paso (memo renderizado o respuesta del chat)."""
    # Primero las citas (una [[cite:adj_x]] se vuelve la cita real) y luego los ids sueltos del texto.
    text, _ = repair_citations(markdown, set(citations), adjustments, red_flags)
    return humanize(text, adjustments, red_flags)
