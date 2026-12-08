"use client";

import { ArrowRight, CircleCheck, CircleHelp, ClipboardList, FileWarning, Scale, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { formatMoney, formatMultiple, formatPct, moneyWithUnit, SEVERITY_LABEL, unitLabel } from "@/lib/format";
import type { RedFlagItem } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarChart, BridgeChart, type BridgeStep } from "./charts";
import { useWorkspace, type WorkspaceTab } from "./workspace-context";

const SEVERITY_ORDER = { CRITICAL_DEALBREAKER: 0, HIGH: 1, MEDIUM: 2 } as const;
const SEVERITY_VARIANT = { CRITICAL_DEALBREAKER: "critical", HIGH: "high", MEDIUM: "medium" } as const;

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" | "bad" | "good" }) {
  return (
    <Card className="p-4">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div
        className={cn(
          "mt-1 whitespace-nowrap text-2xl font-semibold tracking-tight tabular-nums",
          tone === "bad" && "text-destructive",
          tone === "warn" && "text-warning",
          tone === "good" && "text-positive",
        )}
      >
        {value}
      </div>
      {sub && <div className="mt-1 text-sm text-muted-foreground">{sub}</div>}
    </Card>
  );
}

interface StatusItem {
  icon: typeof CircleCheck;
  tone: "ok" | "warn" | "bad";
  title: string;
  detail: string;
  action?: { label: string; tab: WorkspaceTab };
}

function StatusRow({ item, onGo }: { item: StatusItem; onGo: (tab: WorkspaceTab) => void }) {
  const Icon = item.icon;
  return (
    <li className="flex items-start gap-3 rounded-lg border p-3">
      <Icon
        className={cn(
          "mt-0.5 h-5 w-5 shrink-0",
          item.tone === "ok" && "text-positive",
          item.tone === "warn" && "text-amber-600",
          item.tone === "bad" && "text-destructive",
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium leading-snug">{item.title}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{item.detail}</p>
        {item.action && (
          <button onClick={() => onGo(item.action!.tab)} className="mt-1.5 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            {item.action.label} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </li>
  );
}

function RiskRow({ flag }: { flag: RedFlagItem }) {
  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <Badge variant={SEVERITY_VARIANT[flag.severity]} className="mt-0.5 shrink-0">
        {SEVERITY_LABEL[flag.severity]}
      </Badge>
      <p className="min-w-0 flex-1 font-medium leading-snug">{flag.title}</p>
    </li>
  );
}

export function SummaryTab() {
  const { view, unit, trm, setTab } = useWorkspace();
  const { dossier, financials: f } = view;
  const last = f.income_statement[f.income_statement.length - 1];
  const lev = f.leverage[f.leverage.length - 1];
  const base = f.valuation.scenarios.find((s) => s.scenario === "BASE");
  const bridge = f.ebitda_bridge.find((b) => b.period === last.period);
  const c = f.contingencies;
  const unitShort = unit === "COP_M" ? "COP M" : "USD M";

  const pendingAdj = dossier.ebitda_adjustments.filter((a) => a.status === "PENDING_REVIEW");
  const mustHave = dossier.missing_info.filter((m) => m.priority === "MUST_HAVE_FOR_IC");
  const unreadable = dossier.unreadable_or_unmapped_items.length;
  const unbalanced = f.balance_sheet.filter((b) => !b.balance_check.is_balanced);
  const activeFlags = dossier.red_flags
    .filter((fl) => fl.status === "ACTIVE")
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  // Cero verificado vs. ausencia de información: sin procesos identificados no hay un "0" que dé tranquilidad.
  const contingency: StatusItem =
    c.proceeding_ids.length === 0
      ? {
          icon: CircleHelp,
          tone: "warn",
          title: "Contingencias: sin información",
          detail: "Los documentos no mencionan litigios ni procesos. Esto no equivale a cero: confírmelo con el empresario.",
          action: { label: "Ver solicitud", tab: "flags" },
        }
      : c.unprovisioned_probable_or_possible_cop === 0
        ? {
            icon: CircleCheck,
            tone: "ok",
            title: "Contingencias provisionadas",
            detail: `${c.proceeding_ids.length} proceso(s) identificados; todos con provisión según los documentos.`,
          }
        : {
            icon: Scale,
            tone: (c.unprovisioned_pct_of_adjusted_ebitda ?? 0) >= 25 ? "bad" : "warn",
            title: `Contingencias sin provisión: ${moneyWithUnit(c.unprovisioned_probable_or_possible_cop, unit, trm)}`,
            detail: `${c.proceeding_ids.length} proceso(s) probables o posibles · ${formatPct(c.unprovisioned_pct_of_adjusted_ebitda)} del EBITDA ajustado.`,
            action: { label: "Ver detalle", tab: "flags" },
          };

  const status: StatusItem[] = [
    pendingAdj.length
      ? {
          icon: SlidersHorizontal,
          tone: "warn",
          title: `${pendingAdj.length} ajuste(s) de EBITDA por revisar`,
          detail: "No se incluyen en el EBITDA ajustado hasta que los acepte.",
          action: { label: "Revisar", tab: "financials" },
        }
      : { icon: CircleCheck, tone: "ok", title: "Ajustes de EBITDA revisados", detail: "Todos los ajustes propuestos tienen una decisión." },
    contingency,
    mustHave.length
      ? {
          icon: ClipboardList,
          tone: "warn",
          title: `${mustHave.length} documento(s) imprescindibles por pedir`,
          detail: "Información que el Comité necesita y no está en el expediente.",
          action: { label: "Preparar solicitud", tab: "flags" },
        }
      : { icon: CircleCheck, tone: "ok", title: "Información completa para Comité", detail: "No hay documentos imprescindibles pendientes." },
  ];
  if (unbalanced.length || unreadable) {
    status.push({
      icon: unbalanced.length ? TriangleAlert : FileWarning,
      tone: unbalanced.length ? "bad" : "warn",
      title: unbalanced.length ? `Descuadre contable en ${unbalanced.map((b) => b.period).join(", ")}` : `${unreadable} dato(s) no se pudieron leer`,
      detail: unbalanced.length
        ? "Activo ≠ Pasivo + Patrimonio: revise el balance de prueba."
        : "Celdas con errores o cuentas sin clasificar. No se imputó ningún valor.",
      action: { label: "Ver", tab: "financials" },
    });
  }

  const steps: BridgeStep[] = bridge
    ? [
        { label: "EBITDA reportado", value: bridge.ebitda_reported_cop, kind: "total", display: moneyWithUnit(bridge.ebitda_reported_cop, unit, trm) },
        ...dossier.ebitda_adjustments
          .filter((a) => a.period === last.period && a.status === "ACCEPTED")
          .map(
            (a): BridgeStep => ({
              label: a.title,
              value: a.amount_cop,
              kind: "delta",
              display: `${a.amount_cop >= 0 ? "+" : "−"}${formatMoney(Math.abs(a.amount_cop), unit, trm)}`,
              hint: a.rationale,
            }),
          ),
        { label: "EBITDA ajustado", value: bridge.ebitda_adjusted_cop, kind: "total", display: moneyWithUnit(bridge.ebitda_adjusted_cop, unit, trm) },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4">
        <Kpi
          label={`Ingresos ${last.period}`}
          value={moneyWithUnit(last.revenue.value_cop, unit, trm)}
          sub={last.revenue_growth_yoy_pct !== null ? `${last.revenue_growth_yoy_pct >= 0 ? "+" : ""}${formatPct(last.revenue_growth_yoy_pct)} vs. año anterior` : undefined}
        />
        <Kpi
          label={`EBITDA ajustado ${last.period}`}
          value={moneyWithUnit(last.ebitda_adjusted_cop, unit, trm)}
          sub={`Margen ${formatPct(last.ebitda_adjusted_margin_pct)}`}
        />
        <Kpi
          label="Deuda neta / EBITDA ajustado"
          value={formatMultiple(lev.net_debt_to_ebitda_adjusted)}
          sub={`Deuda neta ${moneyWithUnit(lev.net_financial_debt_cop, unit, trm)}`}
        />
        <Kpi
          label="Valor empresa (escenario base)"
          value={base ? moneyWithUnit(base.enterprise_value_cop, unit, trm) : "n/d"}
          sub={base ? `${formatMultiple(base.ev_ebitda_multiple)} EV/EBITDA · Equity ${moneyWithUnit(base.equity_value_cop, unit, trm)}` : f.valuation.message ?? undefined}
        />
      </div>

        <Card>
          <CardHeader>
            <CardTitle>Estado del análisis</CardTitle>
            <CardDescription>Lo que falta antes de llevarlo a Comité</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-2 md:grid-cols-2">
              {status.map((item) => (
                <StatusRow key={item.title} item={item} onGo={setTab} />
              ))}
            </ul>
          </CardContent>
        </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Ingresos por año</CardTitle>
            <CardDescription>{unitLabel(unit)}</CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart
              ariaLabel="Ingresos por año"
              data={f.income_statement.map((r) => ({
                label: r.period,
                value: unit === "COP_M" ? r.revenue.value_cop : r.revenue.value_cop / trm,
                display: formatMoney(r.revenue.value_cop, unit, trm),
                tooltip: [
                  `Ingresos: ${moneyWithUnit(r.revenue.value_cop, unit, trm)}`,
                  r.revenue_growth_yoy_pct !== null ? `Crecimiento: ${formatPct(r.revenue_growth_yoy_pct)}` : "Primer año",
                ],
              }))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>EBITDA ajustado por año</CardTitle>
            <CardDescription>{unitLabel(unit)} · margen sobre ingresos</CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart
              ariaLabel="EBITDA ajustado por año"
              data={f.income_statement.map((r) => ({
                label: r.period,
                value: unit === "COP_M" ? r.ebitda_adjusted_cop : r.ebitda_adjusted_cop / trm,
                display: formatMoney(r.ebitda_adjusted_cop, unit, trm),
                sub: formatPct(r.ebitda_adjusted_margin_pct),
                tooltip: [
                  `EBITDA ajustado: ${moneyWithUnit(r.ebitda_adjusted_cop, unit, trm)}`,
                  `EBITDA reportado: ${moneyWithUnit(r.ebitda_reported_cop, unit, trm)}`,
                  `Margen ajustado: ${formatPct(r.ebitda_adjusted_margin_pct)}`,
                ],
              }))}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
          <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
            <div>
              <CardTitle>Del EBITDA reportado al ajustado ({last.period})</CardTitle>
              <CardDescription>
                Solo ajustes aceptados · {unitShort}
                {bridge && bridge.total_pending_adjustments_cop !== 0 && ` · ${pendingAdj.filter((a) => a.period === last.period).length} pendiente(s) fuera del cálculo`}
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setTab("financials")}>
              Ajustar <ArrowRight />
            </Button>
          </CardHeader>
          <CardContent>
            {steps.length > 2 ? (
              <BridgeChart steps={steps} ariaLabel={`Puente de EBITDA ${last.period}`} />
            ) : (
              <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                Aún no hay ajustes aceptados: el EBITDA ajustado es igual al reportado.
              </p>
            )}
          </CardContent>
        </Card>
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
          <div>
            <CardTitle>Principales riesgos</CardTitle>
            <CardDescription>{activeFlags.length} red flag(s) activas levantadas por el agente escéptico</CardDescription>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setTab("flags")}>
            Ver todos <ArrowRight />
          </Button>
        </CardHeader>
        <CardContent>
          {activeFlags.length === 0 ? (
            <p className="text-sm text-muted-foreground">No hay red flags activas.</p>
          ) : (
            <ul className="divide-y">
              {activeFlags.slice(0, 4).map((flag) => (
                <RiskRow key={flag.id} flag={flag} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        Todas las cifras las calcula el motor determinista v{f.engine_version} ({f.llm_calls} llamadas a IA en cálculos). La IA solo interpreta
        documentos y redacta; cada dato tiene su fuente en la pestaña de Evidencia.
      </p>
    </div>
  );
}
