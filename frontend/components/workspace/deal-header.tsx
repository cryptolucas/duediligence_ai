"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, History, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { MODE_LABEL } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MemoExport } from "./memo-export";
import { useWorkspace } from "./workspace-context";

const trmFormat = new Intl.NumberFormat("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** TRM editable como texto (sin flechas de incremento). Acepta 3.950,25 o 3950.25. */
function TrmField() {
  const { trm, setTrm, trmInfo } = useWorkspace();
  const [text, setText] = useState(trmFormat.format(trm));
  useEffect(() => setText(trmFormat.format(trm)), [trm]);
  const official = trmInfo?.available && trmInfo.value ? trmInfo.value : null;
  const isOfficial = official !== null && Math.abs(official - trm) < 0.01;
  const officialDate = trmInfo?.date
    ? new Date(`${trmInfo.date}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" })
    : "";

  function commit() {
    const normalized = text.replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
    const value = Number(normalized);
    if (Number.isFinite(value) && value >= 100) setTrm(Math.round(value * 100) / 100);
    else setText(trmFormat.format(trm));
  }

  return (
    <div className="flex items-center gap-2 text-sm">
      <label htmlFor="trm" className="font-medium text-muted-foreground">
        TRM
      </label>
      <Input
        id="trm"
        type="text"
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className="h-9 w-28 tabular-nums"
        aria-describedby="trm-source"
      />
      <span id="trm-source" className="hidden text-xs text-muted-foreground xl:inline">
        {isOfficial ? `Oficial · ${officialDate}` : official ? "Manual" : "Supuesta (sin conexión a la TRM oficial)"}
      </span>
      {official && !isOfficial && (
        <Button variant="ghost" size="sm" onClick={() => setTrm(official)} title={`Usar la TRM oficial (${officialDate})`}>
          <RotateCcw /> Oficial
        </Button>
      )}
    </div>
  );
}

export function DealHeader() {
  const { view, unit, setUnit, busy } = useWorkspace();
  const { dossier, financials: f } = view;
  const unbalanced = f.balance_sheet.filter((b) => !b.balance_check.is_balanced);

  return (
    <div className="border-b bg-card">
      <div className="mx-auto flex max-w-5xl flex-wrap items-start justify-between gap-4 px-4 py-5 sm:px-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{dossier.company_name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
            <span>NIT {dossier.nit}</span>
            <span aria-hidden>·</span>
            <span>CIIU {dossier.ciiu_code}</span>
            {dossier.city && (
              <>
                <span aria-hidden>·</span>
                <span>{dossier.city}</span>
              </>
            )}
            <Badge variant="muted">{MODE_LABEL[dossier.llm_mode]}</Badge>
            {unbalanced.length === 0 ? (
              <span className="inline-flex items-center gap-1 text-positive" title="Activo = Pasivo + Patrimonio en todos los periodos">
                <CheckCircle2 className="h-4 w-4" /> Balances cuadrados ({f.periods.join(", ")})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-destructive">
                <TriangleAlert className="h-4 w-4" /> Descuadre en {unbalanced.map((b) => b.period).join(", ")}
              </span>
            )}
            {busy && (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="h-4 w-4 animate-spin" /> Recalculando…
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MemoExport />
          <ProcessingLogDialog />
        </div>
      </div>
      <div className="mx-auto -mt-1 flex max-w-5xl flex-wrap items-center gap-3 px-4 pb-4 sm:px-6">
        <div className="flex rounded-lg border bg-muted/50 p-0.5 text-sm" role="group" aria-label="Moneda de presentación">
          {(["COP_M", "USD"] as const).map((u) => (
            <button
              key={u}
              onClick={() => setUnit(u)}
              aria-pressed={unit === u}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium transition-colors",
                unit === u ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {u === "COP_M" ? "COP millones" : "USD millones"}
            </button>
          ))}
        </div>
        {unit === "USD" && <TrmField />}
      </div>
    </div>
  );
}

function ProcessingLogDialog() {
  const { view } = useWorkspace();
  const f = view.financials;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">
          <History /> Bitácora
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bitácora del análisis</DialogTitle>
          <DialogDescription>
            {view.mode_reason} Motor determinista v{f.engine_version} · {f.llm_calls} llamadas a IA en los cálculos (todas las cifras las
            calcula el motor).
          </DialogDescription>
        </DialogHeader>
        <ol className="space-y-2 text-sm">
          {view.processing_log.map((entry, i) => (
            <li key={i} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{entry.node.replace(/^node_/, "").replace(/_/g, " ")}</span>
                <Badge variant="muted">{entry.mode}</Badge>
                <span className="text-xs text-muted-foreground">
                  {(entry.duration_ms / 1000).toFixed(1)} s · {entry.llm_calls} llamadas a IA
                </span>
              </div>
              <p className="mt-1">{entry.message}</p>
              {entry.notes && entry.notes.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                  {entry.notes.map((n, j) => (
                    <li key={j}>{n}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
