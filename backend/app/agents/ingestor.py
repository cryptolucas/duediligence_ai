"""Nodo 1 — Agente de Ingesta y Normalización PUC.

Flujo:
1. Balances de prueba (XLSX/CSV): filas estructuradas por el parser -> cuentas hoja -> regla PUC
   -> (opcional) revisión del LLM sobre la categoría -> signo normalizado de forma determinista.
2. Periodos sin balance de prueba: si hay LLM, clasifica líneas de los EEFF en PDF; el valor se lee
   del texto de la línea con el parser numérico (el LLM solo elige la columna y la categoría).
3. Lo que no se puede leer con certeza va a ``unreadable_or_unmapped_items`` con su cita.
"""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Optional, Sequence

from app.agents.context import AgentRuntime, NodeTimer, input_budget_chars, run_chunked, split_to_size, units_multiplier
from app.agents.llm_schemas import AccountMappingResponse, StatementMappingResponse
from app.agents.prompts import INGESTOR_ACCOUNTS, INGESTOR_STATEMENTS
from app.schemas.deal import MappedAccountItem, SourceDocument, UnreadableItem
from app.services.citation_guard import build_citation
from app.services.document_parser import ParsedDocument, TrialBalanceRow
from app.services.llm_client import LLMError
from app.services.numbers import find_numbers
from app.services.puc_mapper import (
    detect_sign_convention,
    is_pre_closing,
    rule_based_mapping,
    sign_note,
    to_engine_value,
)

LLM_BATCH_SIZE = 120
STATEMENT_PAGE_RE = re.compile(
    r"estado\s+de\s+situaci[óo]n\s+financiera|balance\s+general|estado\s+de\s+resultados", re.IGNORECASE
)
YEAR_RE = re.compile(r"(?<!\d)(20\d{2})(?!\d)")
LLM_REVIEW_BELOW_CONFIDENCE = 0.9


class IngestionError(ValueError):
    """No se encontró ninguna cifra financiera legible en los documentos."""


def _row_key(document_id: str, row: TrialBalanceRow) -> str:
    return f"{document_id}|{row.sheet}|{row.row}|{row.period}"


def _accounts_overlap(a: Sequence[TrialBalanceRow], b: Sequence[TrialBalanceRow]) -> bool:
    """True si dos grupos de filas traen las mismas cuentas (o una es el nivel agregado de la otra)."""
    codes_a = {r.code for r in a if r.is_leaf and r.display_value}
    codes_b = {r.code for r in b if r.is_leaf and r.display_value}
    return any(x.startswith(y) or y.startswith(x) for x in codes_a for y in codes_b)


def _llm_review_categories(
    rows: Sequence[tuple[str, TrialBalanceRow]], runtime: AgentRuntime, log_notes: list[str]
) -> dict[str, tuple[str, str, float]]:
    """Pide al LLM revisar solo las cuentas ambiguas. ``rows`` = (document_id, fila). Devuelve
    {clave de la fila: (categoría, rationale, confianza)}.

    Las cuentas cuya regla PUC es inequívoca (confianza >= LLM_REVIEW_BELOW_CONFIDENCE: caja, clientes,
    inventarios, ingresos, costo de ventas...) no se envían: el prompt es más corto y barato, y viable con
    modelos locales lentos.
    """
    rows = [(d, r) for d, r in rows if rule_based_mapping(r.code, r.name).confidence < LLM_REVIEW_BELOW_CONFIDENCE]
    if not runtime.uses_llm or not rows:
        return {}
    # El modelo ve ids cortos (c1, c2…): no dependen de nombres de hoja con espacios ni chocan entre archivos.
    short_ids = {f"c{n}": _row_key(d, r) for n, (d, r) in enumerate(rows, start=1)}
    numbered = list(zip(short_ids, (r for _, r in rows)))
    reviewed: dict[str, tuple[str, str, float]] = {}
    # Lote ajustado al presupuesto del modelo (~110 caracteres por cuenta): en planes gratuitos con pocos tokens
    # por minuto se envían lotes más pequeños.
    batch_size = max(20, min(LLM_BATCH_SIZE, input_budget_chars(runtime.llm, INGESTOR_ACCOUNTS) // 110))
    for start in range(0, len(numbered), batch_size):
        batch = numbered[start : start + batch_size]
        listing = "\n".join(
            f"- row_id={short} | código {r.code} | {r.name} | sugerencia regla: {rule_based_mapping(r.code, r.name).category}"
            for short, r in batch
        )
        try:
            response = runtime.llm.complete_json(  # type: ignore[union-attr]
                INGESTOR_ACCOUNTS,
                f"Cuentas a clasificar:\n{listing}",
                AccountMappingResponse,
                deal_id=runtime.deal_id,
                task="ingestor.accounts",
            )
        except LLMError as exc:
            log_notes.append(f"LLM no disponible para clasificar cuentas ({exc}); se usan reglas PUC.")
            return reviewed
        for item in response.items:
            if item.row_id in short_ids:
                reviewed[short_ids[item.row_id]] = (item.standard_category, item.rationale, item.confidence)
    return reviewed


def map_trial_balances(
    parsed: Sequence[ParsedDocument],
    runtime: AgentRuntime,
    log_notes: list[str],
    partial_out: Optional[dict[str, str]] = None,
) -> tuple[list[MappedAccountItem], list[UnreadableItem], list[str], set[str]]:
    """``partial_out`` (opcional) recibe los periodos usados que no cubren un año completo: {periodo: descripción}."""
    accounts: list[MappedAccountItem] = []
    unreadable: list[UnreadableItem] = []
    pre_closing: list[str] = []
    covered_periods: set[str] = set()

    # Un periodo puede venir repartido en varias hojas o archivos (balance en una, resultados en otra): se unen si sus
    # cuentas no se solapan. Si se solapan es el mismo balance repetido: se conserva el primero (evita doble conteo).
    Part = tuple[ParsedDocument, str, list[TrialBalanceRow]]
    groups: dict[str, list[Part]] = {}
    for doc in parsed:
        by_key: dict[tuple[str, str], list[TrialBalanceRow]] = defaultdict(list)
        for row in doc.trial_balance_rows:
            by_key[(row.period, row.sheet)].append(row)
        for (period, sheet), rows in by_key.items():
            accepted = groups.setdefault(period, [])
            if accepted:
                first = f"{accepted[0][0].source.document_name}/{accepted[0][1]}"
                if _accounts_overlap(rows, [r for _, _, prev in accepted for r in prev]):
                    log_notes.append(f"Periodo {period} repetido en {doc.source.document_name}/{sheet}; se conserva {first}.")
                    continue
                log_notes.append(
                    f"Periodo {period}: las cuentas de {doc.source.document_name}/{sheet} se unen con las de {first} (no se solapan)."
                )
            accepted.append((doc, sheet, rows))

    leaf_rows_all = [
        (doc.source.document_id, r) for parts in groups.values() for doc, _, rows in parts for r in rows if r.is_leaf and r.display_value
    ]
    reviewed = _llm_review_categories(leaf_rows_all, runtime, log_notes)

    flat: list[tuple[str, ParsedDocument, str, list[TrialBalanceRow]]] = []
    for period, parts in sorted(groups.items()):
        if is_pre_closing(r.code for _, _, rows in parts for r in rows if r.is_leaf and r.display_value):
            pre_closing.append(period)
        covered_periods.add(period)
        flat.extend((period, doc, sheet, rows) for doc, sheet, rows in parts)

    for period, doc, sheet, rows in flat:
        source: SourceDocument = doc.source
        leaves = [r for r in rows if r.is_leaf]
        convention = detect_sign_convention((r.code, r.display_value) for r in leaves if r.display_value is not None)
        if partial_out is not None and period in doc.partial_periods:
            partial_out[period] = doc.partial_periods[period]
        for r in leaves:
            if r.display_value is None:
                unreadable.append(
                    UnreadableItem(
                        id=f"unr_{source.document_id}_{sheet}_{r.row}",
                        description=f"Cuenta {r.code} {r.name} ({sheet}, celda {r.cell_ref}) con valor ilegible '{r.raw_value_text}'.",
                        reason="El saldo no es un número legible (error de Excel o texto). No se imputa ningún valor.",
                        citation=build_citation(source, sheet, r.quote, 0.3, r.cell_ref),
                    )
                )
                continue
            if r.display_value == 0:
                continue
            rule = rule_based_mapping(r.code, r.name)
            category, rationale, confidence = rule.category, rule.rationale, rule.confidence
            llm_view = reviewed.get(_row_key(source.document_id, r))
            if llm_view is not None:
                if llm_view[0] != rule.category:
                    rationale = f"{rule.rationale} Ajustado por el agente: {llm_view[1]}"
                else:
                    rationale = f"{rule.rationale} Confirmado por el agente: {llm_view[1]}"
                category, confidence = llm_view[0], llm_view[2]
            value = to_engine_value(r.code, category, r.display_value, convention)
            accounts.append(
                MappedAccountItem(
                    raw_account_code=r.code,
                    raw_account_name=r.name or f"Cuenta {r.code}",
                    standard_category=category,  # type: ignore[arg-type]
                    period=period,
                    raw_value_cop=value * units_multiplier(source),
                    mapping_rationale=f"{rationale}{sign_note(convention, category)} (confianza de clasificación {confidence:.2f})",
                    citation=build_citation(source, sheet, r.quote, 0.99, r.cell_ref),
                )
            )
            if category == "UNMAPPED":
                unreadable.append(
                    UnreadableItem(
                        id=f"unm_{source.document_id}_{sheet}_{r.row}",
                        description=f"Cuenta {r.code} {r.name} ({sheet}) no mapeada a una categoría estándar.",
                        reason=rationale,
                        citation=build_citation(source, sheet, r.quote, 0.99, r.cell_ref),
                    )
                )
    return accounts, unreadable, pre_closing, covered_periods


def _statement_lines(documents: Sequence[SourceDocument]) -> dict[str, tuple[SourceDocument, str, str]]:
    """line_id -> (documento, página, texto de la línea) para páginas de estados financieros con cifras."""
    lines: dict[str, tuple[SourceDocument, str, str]] = {}
    for doc in documents:
        if doc.document_type != "FINANCIAL_STATEMENTS_PDF":
            continue
        for page in doc.pages:
            if not STATEMENT_PAGE_RE.search(page.content):
                continue
            for line_no, text in enumerate(page.content.splitlines(), start=1):
                if find_numbers(text):
                    lines[f"{doc.document_id}::{page.page_or_sheet}::{line_no}"] = (doc, page.page_or_sheet, text)
    return lines


def statement_years(lines: dict[str, tuple[SourceDocument, str, str]]) -> set[str]:
    """Años de las columnas de los EEFF: los que aparecen en renglones con al menos dos años (encabezados
    "2025 | 2024") o, si no hay, en cualquier renglón de las páginas de estados."""
    pages = {(doc.document_id, page): doc for doc, page, _ in lines.values()}
    header_years: set[str] = set()
    any_years: set[str] = set()
    for (doc_id, page_name), doc in pages.items():
        page = next(p for p in doc.pages if p.page_or_sheet == page_name)
        for line in page.content.splitlines():
            years = YEAR_RE.findall(line)
            any_years.update(years)
            if len(set(years)) >= 2:
                header_years.update(years)
    return header_years or any_years


def _signed_statement_value(category: str, nature: Optional[str], reported: float) -> float:
    magnitude = abs(reported)
    if category in ("REVENUE", "COGS", "SGA", "DA", "TAXES"):
        return -magnitude if nature == "CONTRA" else magnitude
    if category == "NET_INTEREST":
        return -magnitude if nature == "INCOME" else magnitude
    if category == "OTHER_OP_INCOME_EXP":
        return -magnitude if nature == "EXPENSE" else magnitude
    if category == "EQUITY":
        return reported
    return -magnitude if nature == "CONTRA" else magnitude


def map_pdf_statements(
    documents: Sequence[SourceDocument], covered_periods: set[str], runtime: AgentRuntime, log_notes: list[str]
) -> tuple[list[MappedAccountItem], list[UnreadableItem]]:
    lines = _statement_lines(documents)
    if not lines:
        return [], []
    covered_years = sorted(int(p) for p in covered_periods if YEAR_RE.fullmatch(p))
    uncovered = {
        y
        for y in statement_years(lines)
        if not covered_years or covered_years[0] - 3 <= int(y) <= covered_years[-1] + 1  # descarta "Ley 1116 de 2006"
    } - covered_periods
    if covered_years and not uncovered:
        # El balance de prueba ya trae todos los años de los EEFF: leerlos con el LLM sería redundante (y es la
        # llamada más grande del grafo, crítica con los límites de tokens de los planes gratuitos).
        log_notes.append(
            f"Estados financieros en PDF: los periodos {', '.join(sorted(statement_years(lines)))} ya están cubiertos por el "
            "balance de prueba; se usan como soporte cualitativo (notas) y no como fuente de cifras."
        )
        return [], []
    if not runtime.uses_llm:
        docs = sorted({doc.document_name for doc, _, _ in lines.values()})
        return [], [
            UnreadableItem(
                id="unr_pdf_statements_rules_mode",
                description=f"Estados financieros en PDF ({', '.join(docs)}) no se mapearon a cuentas.",
                reason=(
                    "Sin LLM disponible, solo los balances de prueba en Excel/CSV se mapean automáticamente. "
                    "Cargue el balance de prueba o active un modelo (cloud u Ollama)."
                ),
            )
        ]
    listing = "\n".join(f"- line_id={lid} | {text}" for lid, (_, _, text) in lines.items())
    header = f"Periodos ya cubiertos por balances de prueba (no los mapees): {sorted(covered_periods) or 'ninguno'}\nLíneas:\n"
    chunks = split_to_size(listing, input_budget_chars(runtime.llm, INGESTOR_STATEMENTS + header))
    try:
        responses = run_chunked(
            runtime,
            system=INGESTOR_STATEMENTS,
            schema=StatementMappingResponse,
            task="ingestor.statements",
            chunks=chunks[:6],
            make_user=lambda chunk, i, n: header + chunk,
            fixed_text=header,
            notes=log_notes,
        )
    except LLMError as exc:
        log_notes.append(f"No se pudieron clasificar líneas de EEFF en PDF: {exc}")
        return [], []

    accounts: list[MappedAccountItem] = []
    unreadable: list[UnreadableItem] = []
    seen: set[tuple[str, str]] = set()
    for item in (item for response in responses for item in response.items):
        if item.action != "MAP" or item.line_id not in lines or item.standard_category is None:
            continue
        if not item.period or not YEAR_RE.fullmatch(item.period) or item.period in covered_periods:
            continue
        if (item.line_id, item.period) in seen:
            continue
        seen.add((item.line_id, item.period))
        doc, page, text = lines[item.line_id]
        numbers = [value for raw, value in find_numbers(text) if not YEAR_RE.fullmatch(raw.strip("()"))]
        citation = build_citation(doc, page, text, 0.9)
        if item.column_index is None or item.column_index >= len(numbers):
            unreadable.append(
                UnreadableItem(
                    id=f"unr_{citation.citation_id}_{item.period}",
                    description=f"Línea '{text[:120]}' ({doc.document_name}, {page}) para {item.period}.",
                    reason="El agente señaló una columna que no existe en la línea; no se imputa valor.",
                    citation=citation,
                )
            )
            continue
        reported = numbers[item.column_index]
        value = _signed_statement_value(item.standard_category, item.nature, reported) * units_multiplier(doc)
        accounts.append(
            MappedAccountItem(
                raw_account_code=None,
                raw_account_name=text.split("|")[0].strip()[:160],
                standard_category=item.standard_category,
                period=item.period,
                raw_value_cop=value,
                mapping_rationale=(
                    f"Línea de EEFF en PDF clasificada por el agente: {item.rationale}. Cifra leída de la columna "
                    f"{item.column_index} de la línea y convertida desde {doc.reported_units}."
                ),
                citation=citation,
            )
        )
    return accounts, unreadable


NO_FINANCIALS_MESSAGE = (
    "No se encontraron cifras financieras legibles. Cargue el balance de prueba (XLSX/CSV) o active un LLM "
    "para leer los estados financieros en PDF."
)


def precheck_ingestable(parsed: Sequence[ParsedDocument], uses_llm: bool) -> Optional[str]:
    """Validación rápida antes de encolar: ¿hay algo de lo que el ingestor pueda extraer cifras?"""
    if any(r.display_value for p in parsed for r in p.trial_balance_rows):
        return None
    if uses_llm and _statement_lines([p.source for p in parsed]):
        return None
    return NO_FINANCIALS_MESSAGE


def run_ingestor(parsed: Sequence[ParsedDocument], runtime: AgentRuntime) -> dict:
    timer = NodeTimer("node_ingestor_and_puc_mapper", runtime.effective_mode)
    calls_before = getattr(runtime.llm, "calls", 0)
    notes: list[str] = []
    documents = [p.source for p in parsed]
    partial: dict[str, str] = {}
    accounts, unreadable, pre_closing, covered = map_trial_balances(parsed, runtime, notes, partial)
    pdf_accounts, pdf_unreadable = map_pdf_statements(documents, covered, runtime, notes)
    accounts += pdf_accounts
    unreadable += pdf_unreadable
    for p in parsed:
        for page in p.scanned_pages:
            unreadable.append(
                UnreadableItem(
                    id=f"unr_scan_{p.source.document_id}_{page.replace(' ', '_')}",
                    description=f"{p.source.document_name} — {page} sin capa de texto.",
                    reason="Página escaneada: requiere OCR o una versión digital del documento.",
                )
            )
        notes.extend(p.warnings)
    mapped = [a for a in accounts if a.standard_category != "UNMAPPED"]
    if not mapped:
        raise IngestionError(NO_FINANCIALS_MESSAGE)
    periods = sorted({a.period for a in accounts})
    for period in sorted(set(partial) & set(periods)):
        notes.append(
            f"El balance de {period} es intermedio ({partial[period]}): no se calculan con él crecimientos, días de rotación, "
            "deuda/EBITDA ni valoración."
        )
    return {
        "documents": documents,
        "mapped_accounts": accounts,
        "unreadable_items": unreadable,
        "pre_closing_periods": sorted(set(pre_closing) & set(periods)),
        "partial_periods": sorted(set(partial) & set(periods)),
        "periods": periods,
        "processing_log": [
            timer.entry(
                f"{len(mapped)} cuentas mapeadas en {len(periods)} periodo(s); {len(unreadable)} ítem(s) ilegibles o no mapeados.",
                llm_calls=getattr(runtime.llm, "calls", 0) - calls_before,
                notes=notes,
            )
        ],
    }
