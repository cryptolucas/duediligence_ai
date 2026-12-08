"""Mejoras de la ronda de feedback de testeo: textos legibles, citas verificables, cero vs. dato faltante,
covenant con la misma definición, eliminación de operaciones y TRM del día."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.services.chat import answer_question
from app.services.data_loader import load_benchmarks, load_demo_dossier
from app.services.financial_engine import recalculate_dossier
from app.services.fx import TrmCache
from app.services.memo_renderer import render_memo, resolve_placeholder
from app.services.readable import UNVERIFIED, humanize, readable, repair_citations
from tests.conftest import FakeLLM


@pytest.fixture(scope="module")
def demo():
    dossier = load_demo_dossier()
    _, result = recalculate_dossier(dossier, load_benchmarks())
    return dossier, result


def test_invented_adjustment_placeholders_become_readable(demo):
    dossier, _ = demo
    adj = dossier.ebitda_adjustments[0]
    text = f"Remuneraciones ({{{{{adj.id}}}}}) y también {{{{{adj.id}}}}} y **{adj.id}** (OWNER_COMPENSATION)."
    out = humanize(text, dossier.ebitda_adjustments, dossier.red_flags)
    assert adj.id not in out.replace(f"cite:{adj.citation.citation_id}", "")
    assert "{{" not in out
    assert f"«{adj.title}»" in out
    assert f"[[cite:{adj.citation.citation_id}]]" in out
    assert "OWNER_COMPENSATION" not in out


def test_citation_to_adjustment_id_resolves_to_real_source(demo):
    dossier, _ = demo
    adj, flag = dossier.ebitda_adjustments[1], dossier.red_flags[0]
    ids = set(dossier.citation_index())
    text, unverified = repair_citations(
        f"A [[cite:{adj.id}]] B [[cite:{flag.id}]] C [[cite:cit_inventada]] D ⟦cita no verificada⟧",
        ids,
        dossier.ebitda_adjustments,
        dossier.red_flags,
    )
    assert f"[[cite:{adj.citation.citation_id}]]" in text
    assert f"[[cite:{flag.citations[0].citation_id}]]" in text
    assert text.count(UNVERIFIED) == 2 and unverified == 2


def test_readable_memo_has_no_internal_codes(demo):
    dossier, result = demo
    memo = readable(render_memo(dossier.memo_markdown_template, result), dossier.citation_index(), dossier.ebitda_adjustments, dossier.red_flags)
    for code in ("PENDING_REVIEW", "MUST_HAVE_FOR_IC", "{{"):
        assert code not in memo


def test_contingencies_without_proceedings_are_missing_not_zero(demo):
    dossier, _ = demo
    empty_profile = dossier.corporate_profile.model_copy(update={"legal_proceedings": []})
    _, result = recalculate_dossier(dossier.model_copy(update={"corporate_profile": empty_profile}), load_benchmarks())
    assert result.contingencies.proceeding_ids == []
    assert resolve_placeholder("contingencies:unprovisioned", result) == "sin información en los documentos"
    assert resolve_placeholder("contingencies:pct_adj_ebitda", result) == "n/d"
    # Con procesos identificados el valor sí es una cifra.
    _, full = recalculate_dossier(dossier, load_benchmarks())
    assert resolve_placeholder("contingencies:unprovisioned", full).startswith("COP ")


def test_covenant_definition_metric(demo):
    _, result = demo
    last = result.periods[-1]
    lev = result.leverage[-1]
    inc = result.income_statement[-1]
    expected = round(lev.gross_financial_debt_cop / inc.ebitda_reported_cop, 2)
    assert resolve_placeholder(f"metric:gross_debt_to_ebitda_reported:{last}", result) == f"{expected:.2f}x".replace(".", ",")


def test_llm_chat_marks_unverified_and_uses_readable_names(demo):
    dossier, result = demo
    adj = dossier.ebitda_adjustments[0]
    llm = FakeLLM(
        {
            "chat": lambda user: {
                "answer_markdown": f"El ajuste {adj.id} ({adj.category}) [[cite:{adj.id}]]. Canon de $498 millones [[cite:cit_no_existe]].",
                "scenario_overrides": {},
            }
        }
    )
    response = answer_question(dossier, result, load_benchmarks(), "¿qué es ese ajuste?", llm)
    assert adj.title in response.answer_markdown
    assert f"[[cite:{adj.citation.citation_id}]]" in response.answer_markdown
    assert UNVERIFIED in response.answer_markdown
    assert "pendiente de verificar" in response.answer_markdown and "Atención" in response.answer_markdown
    assert adj.citation.citation_id in {c.citation_id for c in response.citations}
    # El prompt del chat lleva la cita de cada ajuste para que el modelo pueda citarla.
    assert f"cita {adj.citation.citation_id}" in llm.prompts[0][2]


@pytest.fixture()
def client(settings):
    return TestClient(create_app(settings, trm_cache=TrmCache(lambda: {"value": 3950.5, "date": "2026-12-08"})))


def test_delete_deal_only_from_owner_browser(client):
    mine = {"X-Workspace-Id": "ws-propio"}
    deal_id = client.post("/api/deals/upload", data={"use_demo": "true"}, headers=mine).json()["dossier"]["deal_id"]
    assert client.delete(f"/api/deals/{deal_id}", headers={"X-Workspace-Id": "ws-otro"}).status_code == 403
    assert client.delete(f"/api/deals/{deal_id}").status_code == 403
    assert client.delete(f"/api/deals/{deal_id}", headers=mine).status_code == 200
    assert client.get(f"/api/deals/{deal_id}").status_code == 404
    assert deal_id not in [d["deal_id"] for d in client.get("/api/deals", headers=mine).json()]
    assert client.delete(f"/api/deals/{deal_id}", headers=mine).status_code == 404


def test_trm_endpoint_and_fallback(client, settings):
    body = client.get("/api/fx/trm").json()
    assert body["available"] is True and body["value"] == 3950.5 and body["date"] == "2026-12-08"
    offline = TestClient(create_app(settings, trm_cache=TrmCache(lambda: None)))
    body = offline.get("/api/fx/trm").json()
    assert body["available"] is False and body["value"] is None


def test_deal_view_memo_is_readable(client):
    view = client.post("/api/deals/upload", data={"use_demo": "true"}).json()
    memo = view["memo_markdown"]
    assert "PENDING_REVIEW" not in memo and "⟦cita no verificada⟧" not in memo
