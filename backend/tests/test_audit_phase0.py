"""Regresiones de la auditoría de diciembre de 2026 (fase 0).

Cada test reproduce un fallo que se confirmó ejecutando el código y fija su corrección:
lectura del balance de prueba (periodo, columnas, hojas), trazabilidad de lo que propone el LLM,
alertas deterministas, control de acceso por operación y límites de carga.
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook

from app.agents.analyst import analyze_with_llm, resolve_company
from app.agents.context import AgentRuntime
from app.agents.graph import run_deal_pipeline
from app.agents.ingestor import map_trial_balances
from app.agents.skeptic import run_skeptic
from app.main import create_app
from app.schemas.deal import CitedFact, DocumentPage, MappedAccountItem, SourceCitation, SourceDocument
from app.services import financial_engine as fe
from app.services.citation_guard import value_supported_by_quote
from app.services.data_loader import load_benchmarks, load_demo_dossier
from app.services.document_parser import detect_period
from app.services.document_validation import assign_slot, validate_file
from app.services.numbers import unit_multiplier_in_text
from tests.conftest import FakeLLM

HEADER = ["Código", "Nombre", "Saldo anterior", "Débitos", "Créditos", "Nuevo saldo"]
# Balance de prueba mínimo en convención "débito positivo" (créditos negativos): cuadra en cero.
ACCOUNTS = [
    [1105, "Caja", 0, 0, 0, 1_000],
    [1305, "Clientes", 0, 0, 0, 4_000],
    [2205, "Proveedores", 0, 0, 0, -2_000],
    [3115, "Capital", 0, 0, 0, -1_000],
    [4135, "Ventas", 0, 0, 0, -9_000],
    [5105, "Gastos de personal", 0, 0, 0, 3_000],
    [6135, "Costo de ventas", 0, 0, 0, 4_000],
]


def _workbook(tmp_path: Path, name: str, sheets: dict[str, list[list]]) -> Path:
    wb = Workbook()
    wb.remove(wb.active)
    for title, rows in sheets.items():
        ws = wb.create_sheet(title)
        for row in rows:
            ws.append(row)
    path = tmp_path / name
    wb.save(path)
    return path


def _trial_balance(tmp_path: Path, name: str, sheets: dict[str, list[list]]):
    validation, parsed = validate_file(_workbook(tmp_path, name, sheets), "TRIAL_BALANCE", name, "doc_tb")
    return validation, assign_slot(parsed, "TRIAL_BALANCE")


def _balances(parsed, period: str) -> dict[str, float]:
    return {r.code: r.display_value for r in parsed.trial_balance_rows if r.period == period and r.is_leaf}


def _messages(validation) -> str:
    return " | ".join(issue.message for issue in validation.issues)


def _rules_runtime() -> AgentRuntime:
    return AgentRuntime("deal-test", "RULES_FALLBACK", load_benchmarks(), None)


# ---------------------------------------------------------------------------
# Periodo del balance (E1, E4)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "header_lines, year, is_partial",
    [
        (["Balance de prueba a 31 de diciembre de 2024", "Fecha de impresión: 15/01/2025"], "2024", False),
        (["Balance de prueba | Fecha de impresión: | 2025-01-15 00:00:00", "Periodo: diciembre de 2024"], "2024", False),
        (["Generado por: contador 2025-02-03 08:15", "Año fiscal 2024"], "2024", False),
        (["Balance de prueba del 01/01/2024 al 31/12/2024"], "2024", False),
        (["Balance de prueba del 01/01/2025 al 30/06/2025"], "2025", True),
        (["Enero a junio de 2025"], "2025", True),
        (["Corte: 30 de septiembre de 2025"], "2025", True),
        (["Balance de prueba 2023"], "2023", False),
    ],
)
def test_period_comes_from_the_cutoff_date_not_from_the_print_date(header_lines, year, is_partial):
    period = detect_period("Hoja1", header_lines, "balance_prueba.xlsx")
    assert period is not None and period.year == year
    assert bool(period.partial_note) is is_partial


def test_sheet_and_file_names_still_identify_the_year():
    assert detect_period("BP_2025", [], "export.xlsx").year == "2025"
    # Una fecha de corte explícita en el encabezado pesa más que un año suelto en el nombre de la hoja.
    assert detect_period("Export 2025", ["Balance de prueba a 31 de diciembre de 2024"], "export.xlsx").year == "2024"
    assert detect_period("Hoja1", [], "Balance_2024.xlsx").year == "2024"
    assert detect_period("Hoja1", [], "export.xlsx", "Código | Nombre | Saldo final") is None
    # Los títulos de columna son el último recurso: un año en otra columna no gana al del nombre del archivo.
    assert detect_period("Hoja1", [], "bp_2025.xlsx", "Código | Nombre | Saldo final | Presupuesto 2026").year == "2025"
    assert detect_period("Hoja1", [], "export.xlsx", "Código | Nombre | Débito 2025 | Crédito 2025").year == "2025"


def test_a_2024_balance_printed_in_2025_is_a_2024_balance(tmp_path):
    rows = [
        ["ALIMENTOS XYZ S.A.S."],
        ["Balance de prueba a 31 de diciembre de 2024"],
        ["Fecha de impresión:", datetime(2025, 1, 15)],
        HEADER,
        *ACCOUNTS,
    ]
    validation, parsed = _trial_balance(tmp_path, "balance_prueba.xlsx", {"Hoja1": rows})
    assert {r.period for r in parsed.trial_balance_rows} == {"2024"}
    assert validation.periods == ["2024"] and parsed.partial_periods == {}


def test_an_interim_balance_is_flagged_and_kept_out_of_growth_and_valuation(tmp_path):
    full_year = [[code, name, 0, 0, 0, value * 2] for code, name, _, _, _, value in ACCOUNTS]
    sheets = {
        "BP_2024": [HEADER, *full_year],
        "Hoja2": [["Balance de prueba del 01/01/2025 al 30/06/2025"], HEADER, *ACCOUNTS],
    }
    validation, parsed = _trial_balance(tmp_path, "balances.xlsx", sheets)
    assert parsed.partial_periods == {"2025": "6 mes(es), corte a junio de 2025"}
    assert "El balance de 2025 es intermedio" in _messages(validation)

    dossier, result, _ = run_deal_pipeline(
        deal_id="deal-interim",
        effective_mode="RULES_FALLBACK",
        benchmarks=load_benchmarks(),
        parsed_documents=[parsed],
        company_hints={"company_name": "Alimentos XYZ S.A.S.", "nit": "900.123.456-7", "ciiu_code": "1081"},
    )
    assert dossier.partial_year_periods == ["2025"]
    income = {r.period: r for r in result.income_statement}
    assert income["2025"].revenue_growth_yoy_pct is None  # seis meses contra doce no es un crecimiento
    assert next(w for w in result.working_capital if w.period == "2025").dso_days is None
    assert next(lev for lev in result.leverage if lev.period == "2025").net_debt_to_ebitda_adjusted is None
    assert result.growth.revenue_cagr_pct is None
    assert result.valuation.status == "NOT_MEANINGFUL" and "año completo" in result.valuation.message
    assert [w.period for w in result.warnings if w.code == "PARTIAL_PERIOD"] == ["2025"]
    assert "rf_rule_ventas" not in {f.id for f in dossier.red_flags}  # la «caída» de ingresos era el corte a junio
    assert "mi_rule_periodo_parcial" in {m.id for m in dossier.missing_info}

    # Los años completos no se ven afectados: sin el periodo parcial la valoración sí se calcula.
    annual = fe.run_financial_engine(dossier.mapped_accounts, [], "1081", load_benchmarks(), periods=["2024", "2025"])
    assert annual.valuation.status == "OK" and annual.growth.revenue_cagr_pct is not None


# ---------------------------------------------------------------------------
# Columnas de saldo (E2, E3)
# ---------------------------------------------------------------------------


def test_one_balance_column_per_year_is_read_per_year(tmp_path):
    rows = [
        ["Código", "Nombre", "Saldo 2024", "Saldo 2025"],
        [1105, "Caja", 100, 900],
        [1305, "Clientes", 200, 800],
        [2205, "Proveedores", -150, -700],
        [3115, "Capital", -50, -50],
        [4135, "Ventas", -1_000, -5_000],
        [5105, "Gastos", 400, 2_000],
        [6135, "Costo", 500, 2_050],
    ]
    validation, parsed = _trial_balance(tmp_path, "bp_comparativo.xlsx", {"Hoja1": rows})
    assert validation.periods == ["2024", "2025"]
    assert _balances(parsed, "2024")["1105"] == 100 and _balances(parsed, "2025")["1105"] == 900
    assert _balances(parsed, "2025")["4135"] == -5_000


def test_a_single_dated_column_does_not_replace_the_balance_column(tmp_path):
    rows = [["Código", "Nombre", "Saldo final", "Presupuesto 2026"], *[[code, name, value, 1] for code, name, _, _, _, value in ACCOUNTS]]
    validation, parsed = _trial_balance(tmp_path, "bp_2025.xlsx", {"Hoja1": rows})
    assert validation.periods == ["2025"] and _balances(parsed, "2025")["1105"] == 1_000


def test_final_balance_split_in_debit_and_credit_columns_is_netted(tmp_path):
    rows = [
        ["Código", "Nombre", "Saldo anterior débito", "Saldo anterior crédito", "Saldo final débito", "Saldo final crédito"],
        [1105, "Caja", 5, None, 1_000, None],
        [1110, "Bancos", None, None, 5_000, None],
        [1305, "Clientes", None, None, 4_000, None],
        [2205, "Proveedores", None, 7, None, 2_000],
        [2105, "Bancos nacionales", None, None, None, 6_000],
        [3115, "Capital", None, None, None, 1_000],
        [4135, "Ventas", None, None, None, 14_000],
        [5105, "Gastos de personal", None, None, 3_000, None],
        [6135, "Costo de ventas", None, None, 10_000, None],
    ]
    validation, parsed = _trial_balance(tmp_path, "bp_2025.xlsx", {"Hoja1": rows})
    balances = _balances(parsed, "2025")
    assert balances["1105"] == 1_000 and balances["2205"] == -2_000 and balances["4135"] == -14_000
    assert "no cuadran" not in _messages(validation) and "ingresos" not in _messages(validation)
    credit_row = next(r for r in parsed.trial_balance_rows if r.code == "4135")
    assert credit_row.cell_ref == "F8"  # la cita apunta a la celda que trae el saldo

    accounts, _, _, _ = map_trial_balances([parsed], _rules_runtime(), [])
    by_category = {a.standard_category: a.raw_value_cop for a in accounts}
    assert by_category["REVENUE"] == 14_000 and by_category["ACCOUNTS_PAYABLE"] == 2_000


def test_a_balance_whose_debits_and_credits_do_not_match_gets_the_right_warning(tmp_path):
    debit_only = [row for row in ACCOUNTS if row[5] > 0] + [[1110, "Bancos", 0, 0, 0, 500], [1435, "Mercancías", 0, 0, 0, 700]]
    validation, _ = _trial_balance(tmp_path, "bp_2025.xlsx", {"Hoja1": [HEADER, *debit_only]})
    assert "Los débitos y créditos de 2025 no cuadran" in _messages(validation)

    complete, _ = _trial_balance(tmp_path, "bp_2025_ok.xlsx", {"Hoja1": [HEADER, *ACCOUNTS]})
    assert "no cuadran" not in _messages(complete)


# ---------------------------------------------------------------------------
# Un año repartido en varias hojas (E5)
# ---------------------------------------------------------------------------


def test_the_same_year_split_in_two_sheets_is_merged(tmp_path):
    sheets = {
        "Balance 2025": [HEADER, *[row for row in ACCOUNTS if str(row[0])[0] in "123"]],
        "Resultados 2025": [HEADER, *[row for row in ACCOUNTS if str(row[0])[0] in "456"]],
    }
    validation, parsed = _trial_balance(tmp_path, "balance_2025.xlsx", sheets)
    notes: list[str] = []
    accounts, _, pre_closing, covered = map_trial_balances([parsed], _rules_runtime(), notes)
    assert {a.standard_category for a in accounts} >= {"CASH", "EQUITY", "REVENUE", "COGS", "SGA"}
    assert len(accounts) == len(ACCOUNTS) and covered == {"2025"}
    assert pre_closing == ["2025"]  # se evalúa con las dos hojas juntas
    assert any("se unen" in note for note in notes)
    assert "no cuadran" not in _messages(validation)  # juntas, las dos hojas cuadran


def test_the_same_year_repeated_in_two_sheets_is_not_counted_twice(tmp_path):
    sheets = {"BP_2025": [HEADER, *ACCOUNTS], "Copia 2025": [HEADER, *ACCOUNTS]}
    _, parsed = _trial_balance(tmp_path, "balance_2025.xlsx", sheets)
    notes: list[str] = []
    accounts, _, _, _ = map_trial_balances([parsed], _rules_runtime(), notes)
    assert len(accounts) == len(ACCOUNTS)
    assert any("repetido" in note for note in notes)


def test_llm_account_review_uses_ids_that_survive_sheet_names_with_spaces(tmp_path):
    rows = [HEADER, *ACCOUNTS, [1380, "Deudores varios", 0, 0, 0, 300], [3605, "Utilidad", 0, 0, 0, -300]]
    _, parsed = _trial_balance(tmp_path, "bp.xlsx", {"Balance general 2025": rows})
    seen: list[str] = []

    def review(prompt: str) -> dict:
        import re

        ids = re.findall(r"row_id=(\S+) \|", prompt)
        seen.extend(ids)
        return {"items": [{"row_id": rid, "standard_category": "OTHER_CURRENT_ASSETS", "rationale": "ok", "confidence": 0.9} for rid in ids]}

    llm = FakeLLM({"ingestor.accounts": review})
    accounts, _, _, _ = map_trial_balances([parsed], AgentRuntime("deal-test", "CLOUD_API", load_benchmarks(), llm), [])
    assert seen and all(" " not in rid for rid in seen)
    reviewed = next(a for a in accounts if a.raw_account_code == "1380")
    assert "Confirmado por el agente" in reviewed.mapping_rationale


# ---------------------------------------------------------------------------
# Trazabilidad de lo que propone el LLM (T1, T2)
# ---------------------------------------------------------------------------

NOTES = (
    "ESTADOS FINANCIEROS 2025 - Cifras expresadas en miles de pesos colombianos\n"
    "NIT 900.123.456-7\n"
    "Nota 12. Partes relacionadas: la compañía pagó arriendo a su accionista por $350 millones durante 2025.\n"
    "Nota 13. Honorarios extraordinarios de abogados | 85.000\n"
    "Nota 15. Contingencias: demanda laboral con pretensiones por 500.000; la administración la califica como probable.\n"
    "Representante legal: Juan Pérez Gómez\n"
    "Accionistas: Inversiones Andinas S.A.S. con el 60 % del capital"
)


def _statements() -> SourceDocument:
    return SourceDocument(
        document_id="doc_fs",
        document_name="EEFF_2025.pdf",
        document_type="FINANCIAL_STATEMENTS_PDF",
        file_format="PDF",
        description="Estados financieros de prueba.",
        reported_units="Miles de COP",
        upload_slot="FINANCIAL_STATEMENTS",
        pages=[DocumentPage(page_or_sheet="Página 1", content=NOTES)],
    )


def _evidence(quote: str) -> dict:
    return {"document_id": "doc_fs", "page_or_sheet": "Página 1", "exact_quote": quote}


def _analyze(response: dict):
    notes: list[str] = []
    llm = FakeLLM({"analyst": lambda prompt: response})
    adjustments, profile = analyze_with_llm([_statements()], ["2025"], AgentRuntime("deal-test", "CLOUD_API", {}, llm), notes)
    return adjustments, profile, " ".join(notes)


def _adjustment(amount: float, quote: str, title: str = "Ajuste") -> dict:
    return {
        "title": title, "category": "OTHER", "period": "2025", "direction": "ADD_BACK",
        "amount_as_reported": amount, "rationale": "Según la nota.", "evidence": _evidence(quote),
    }  # fmt: skip


def test_the_unit_written_next_to_the_figure_beats_the_document_unit():
    adjustments, _, _ = _analyze(
        {
            "adjustments": [
                _adjustment(350, "pagó arriendo a su accionista por $350 millones durante 2025", "Arriendo"),
                _adjustment(85_000, "Honorarios extraordinarios de abogados | 85.000", "Honorarios"),
            ]
        }
    )
    by_title = {a.title: a for a in adjustments}
    assert by_title["Arriendo"].amount_cop == 350_000_000 and by_title["Arriendo"].status == "ACCEPTED"
    assert by_title["Honorarios"].amount_cop == 85_000_000  # sin unidad propia: la del documento (miles)


@pytest.mark.parametrize(
    "text, amount, expected",
    [
        ("por $350 millones durante 2025", 350, 1e6),
        ("un préstamo de 1,5 mil millones", 1.5, 1e9),
        ("cerca de 200 mil pesos", 200, 1e3),
        ("ventas de 12 miles de millones", 12, 1e9),
        ("Honorarios | 85.000", 85_000, None),
        ("2.000 militares en la zona", 2_000, None),
    ],
)
def test_unit_multiplier_in_text(text, amount, expected):
    assert unit_multiplier_in_text(amount, text) == expected


def test_a_fact_is_verified_only_when_the_quote_contains_its_value():
    _, invented, notes = _analyze({"nit": {"value": "811.999.888-1", "evidence": _evidence("Representante legal: Juan Pérez Gómez")}})
    assert invented.nit.status == "UNVERIFIED" and "no aparece en la cita" in notes

    _, real, _ = _analyze(
        {
            "nit": {"value": "900.123.456-7", "evidence": _evidence("NIT 900.123.456-7")},
            "legal_representative": {"value": "JUAN PEREZ GOMEZ", "evidence": _evidence("Representante legal: Juan Pérez Gómez")},
        }
    )
    assert real.nit.status == "VERIFIED" and real.legal_representative.status == "VERIFIED"


@pytest.mark.parametrize(
    "value, quote, supported",
    [
        ("900.123.456-7", "NIT 900.123.456-7", True),
        ("900123456-7", "Nit: 900.123.456 - 7", True),
        ("811.999.888-1", "NIT 900.123.456-7", False),
        ("1081 - Elaboración de productos de panadería", "CIIU: 1081 - Elaboración de productos de panadería", True),
        ("1081", "Actividad principal: 4631", False),
        ("Juan Pérez Gómez", "REPRESENTANTE LEGAL: JUAN PEREZ GOMEZ", True),
        ("María Rodríguez", "Representante legal: Juan Pérez Gómez", False),
    ],
)
def test_value_supported_by_quote(value, quote, supported):
    assert value_supported_by_quote(value, quote) is supported


def test_an_unverified_fact_does_not_override_what_the_analyst_typed():
    citation = SourceCitation(
        citation_id="cit_x", document_id="doc_fs", document_name="EEFF_2025.pdf", page_or_sheet="Página 1", exact_quote="x", confidence=0.5
    )
    _, profile, _ = _analyze({})
    unverified = profile.model_copy(update={"nit": CitedFact(label="NIT", value="811.999.888-1", status="UNVERIFIED", citation=citation)})
    assert resolve_company(unverified, {"nit": "900.123.456-7"}, [])["nit"] == "900.123.456-7"
    assert resolve_company(unverified, {}, [])["nit"] == "811.999.888-1"  # sin nada mejor, se muestra (marcado sin verificar)
    verified = profile.model_copy(update={"nit": CitedFact(label="NIT", value="900.123.456-7", status="VERIFIED", citation=citation)})
    assert resolve_company(verified, {"nit": "111"}, [])["nit"] == "900.123.456-7"


def test_a_provision_or_an_ownership_share_must_appear_in_the_quote():
    quote = "demanda laboral con pretensiones por 500.000; la administración la califica como probable"
    proceeding = {
        "proceeding_type": "LABORAL", "description": "Demanda laboral", "claimed_amount_as_reported": 500_000,
        "provisioned_amount_as_reported": 500_000, "probability": "PROBABLE", "evidence": _evidence(quote),
    }  # fmt: skip
    holders = [
        {"name": "Inversiones Andinas S.A.S.", "ownership_pct": 60, "evidence": _evidence("Inversiones Andinas S.A.S. con el 60 % del capital")},
        {"name": "Inversiones Andinas S.A.S.", "ownership_pct": 85, "evidence": _evidence("Accionistas: Inversiones Andinas S.A.S.")},
    ]
    _, profile, notes = _analyze({"legal_proceedings": [proceeding], "shareholders": holders})
    # La cita solo habla de la pretensión: la "provisión" de 500.000 dejaría la exposición en cero sin respaldo.
    assert profile.legal_proceedings[0].claimed_amount_cop == 500_000_000
    assert profile.legal_proceedings[0].provisioned_amount_cop == 0
    assert "provisión no literal" in notes
    assert [s.ownership_pct for s in profile.shareholders] == [60, None]


def test_a_short_quote_cannot_support_an_adjustment():
    adjustments, _, notes = _analyze({"adjustments": [_adjustment(350, "accionista")]})
    assert adjustments == [] and "cita no encontrada" in notes
    # Un renglón corto de tabla (concepto y cifra) sí es evidencia suficiente.
    adjustments, _, _ = _analyze({"adjustments": [_adjustment(85_000, "abogados | 85.000")]})
    assert [a.amount_cop for a in adjustments] == [85_000_000]


# ---------------------------------------------------------------------------
# Alertas deterministas (T3)
# ---------------------------------------------------------------------------


def test_deterministic_red_flags_survive_when_the_llm_finds_nothing():
    dossier = load_demo_dossier()
    _, result = fe.recalculate_dossier(dossier, load_benchmarks())
    state = {
        "documents": dossier.documents,
        "financials": result,
        "ebitda_adjustments": dossier.ebitda_adjustments,
        "corporate_profile": dossier.corporate_profile,
        "mapped_accounts": dossier.mapped_accounts,
        "unreadable_items": dossier.unreadable_or_unmapped_items,
        "company": {"company_name": dossier.company_name, "nit": dossier.nit, "ciiu_code": dossier.ciiu_code, "city": dossier.city},
    }
    silent_llm = FakeLLM({"skeptic": lambda prompt: {"red_flags": [], "missing_info": []}})
    flags = run_skeptic(dict(state), AgentRuntime("deal-test", "CLOUD_API", load_benchmarks(), silent_llm))["red_flags"]
    assert {"rf_rule_cartera", "rf_rule_caja", "rf_rule_contingencias"} <= {f.id for f in flags}


# ---------------------------------------------------------------------------
# Control de acceso por operación y límites de carga (S1, S2)
# ---------------------------------------------------------------------------


def test_only_the_browser_that_created_a_deal_can_change_it(settings):
    client = TestClient(create_app(settings))
    owner, visitor = {"X-Workspace-Id": "ws-propio"}, {"X-Workspace-Id": "ws-visita"}
    view = client.post("/api/deals/upload", data={"use_demo": "true"}, headers=owner).json()
    deal_id, adjustment = view["dossier"]["deal_id"], view["dossier"]["ebitda_adjustments"][0]
    change = {"adjustment_statuses": {adjustment["id"]: "REJECTED"}}

    assert client.get(f"/api/deals/{deal_id}", headers=visitor).status_code == 200  # el enlace directo sigue siendo de lectura
    assert client.post(f"/api/deals/{deal_id}/recalculate", json={**change, "persist": False}, headers=visitor).status_code == 200
    denied = client.post(f"/api/deals/{deal_id}/recalculate", json=change, headers=visitor)
    assert denied.status_code == 403 and "solo lectura" in denied.json()["detail"]
    assert client.post(f"/api/deals/{deal_id}/chat", json={"message": "resumen"}, headers=visitor).status_code == 403
    assert client.post(f"/api/deals/{deal_id}/recalculate", json=change).status_code == 403  # sin cabecera tampoco

    stored = client.get(f"/api/deals/{deal_id}", headers=owner).json()
    assert stored["dossier"]["ebitda_adjustments"][0]["status"] == adjustment["status"] and stored["chat_history"] == []
    assert client.post(f"/api/deals/{deal_id}/recalculate", json=change, headers=owner).status_code == 200
    assert client.post(f"/api/deals/{deal_id}/chat", json={"message": "resumen"}, headers=owner).status_code == 200

    # Operaciones sin dueño (creadas antes de los espacios de trabajo): siguen abiertas.
    legacy = client.post("/api/deals/upload", data={"use_demo": "true"}).json()["dossier"]
    reject = {"adjustment_statuses": {legacy["ebitda_adjustments"][0]["id"]: "REJECTED"}}
    assert client.post(f"/api/deals/{legacy['deal_id']}/recalculate", json=reject, headers=visitor).status_code == 200


def test_oversized_uploads_are_rejected_before_being_parsed(settings, monkeypatch):
    monkeypatch.setattr("app.main.MAX_FILE_MB", 1)
    monkeypatch.setattr("app.main.MAX_TOTAL_UPLOAD_MB", 1)
    client = TestClient(create_app(settings))
    megabyte = 1024 * 1024

    # Supera el máximo de la petición: se rechaza por su Content-Length, sin leer el cuerpo.
    huge = {"file": ("grande.pdf", b"x" * (3 * megabyte), "application/pdf")}
    assert client.post("/api/documents/validate", files=huge, data={"slot": "OTHER"}).status_code == 413
    upload = client.post("/api/deals/upload", files={"other_files": ("grande.pdf", b"x" * (4 * megabyte))}, data={"llm_mode": "CLOUD_API"})
    assert upload.status_code == 413

    # Cabe en la petición pero supera el máximo por archivo: se responde sin intentar abrirlo.
    large = {"file": ("mediano.pdf", b"x" * (megabyte + megabyte // 2), "application/pdf")}
    body = client.post("/api/documents/validate", files=large, data={"slot": "OTHER"}).json()
    assert body["status"] == "error" and body["summary"] == "Archivo muy grande"

    # Varios archivos que juntos superan el total: se corta al leer, antes de procesarlos.
    files = [("other_files", (f"parte_{n}.txt", b"x" * (megabyte // 2 + 1000))) for n in range(3)]
    assert client.post("/api/deals/upload", files=files, data={"llm_mode": "CLOUD_API"}).status_code == 413


def test_the_frontend_is_served_with_headers_that_block_external_images(settings, tmp_path):
    (tmp_path / "index.html").write_text("<html><body>Catalejo</body></html>", encoding="utf-8")
    client = TestClient(create_app(settings.__class__(**{**settings.__dict__, "frontend_dir": tmp_path})))
    response = client.get("/")
    assert response.status_code == 200
    assert "img-src 'self'" in response.headers["content-security-policy"]
    assert response.headers["x-content-type-options"] == "nosniff"
