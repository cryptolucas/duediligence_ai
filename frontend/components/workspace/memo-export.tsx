"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Download, FileDown, Printer } from "lucide-react";
import { countUnresolved } from "@/lib/citations";
import { shortPage } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Markdown } from "./markdown";
import { useWorkspace } from "./workspace-context";

interface Check {
  ok: boolean;
  label: string;
  detail: string;
}

/** Puntos que deben resolverse antes de que el memo sea un documento final para Comité. */
function useExportChecks(): Check[] {
  const { view } = useWorkspace();
  return useMemo(() => {
    const { unverified, missing } = countUnresolved(view.memo_markdown);
    const pending = view.dossier.ebitda_adjustments.filter((a) => a.status === "PENDING_REVIEW").length;
    const unbalanced = view.financials.balance_sheet.filter((b) => !b.balance_check.is_balanced).length;
    return [
      {
        ok: pending === 0,
        label: "Ajustes de EBITDA revisados",
        detail: pending ? `${pending} ajuste(s) siguen pendientes de revisión.` : "Todos los ajustes están aceptados o rechazados.",
      },
      {
        ok: unverified === 0,
        label: "Afirmaciones con fuente verificada",
        detail: unverified ? `${unverified} afirmación(es) del memo están pendientes de verificar.` : "Todas las citas del memo se verificaron.",
      },
      {
        ok: missing === 0,
        label: "Cifras completas",
        detail: missing ? `${missing} cifra(s) no se pudieron calcular por falta de datos.` : "El motor resolvió todas las cifras.",
      },
      {
        ok: unbalanced === 0,
        label: "Balances cuadrados",
        detail: unbalanced ? `${unbalanced} periodo(s) con descuadre contable.` : "Activo = Pasivo + Patrimonio en todos los periodos.",
      },
    ];
  }, [view]);
}

function slug(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 60);
}

export function MemoExport() {
  const { view, citationIndex } = useWorkspace();
  const checks = useExportChecks();
  const pending = checks.filter((c) => !c.ok);
  const [open, setOpen] = useState(false);
  const [acceptDraft, setAcceptDraft] = useState(false);
  const [printing, setPrinting] = useState(false);
  const isDraft = pending.length > 0;
  const canExport = !isDraft || acceptDraft;
  const today = new Date().toLocaleDateString("es-CO", { year: "numeric", month: "long", day: "numeric" });
  const draftNote = isDraft
    ? `BORRADOR — ${pending.length} punto(s) por resolver antes de Comité: ${pending.map((p) => p.detail).join(" ")}`
    : null;

  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    // window.print() bloquea hasta cerrar el diálogo; afterprint queda como respaldo.
    const timer = setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 100);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);

  function downloadMarkdown() {
    const body = view.memo_markdown
      .replace(/\[\[cite:([A-Za-z0-9_\-]+)\]\]/g, (_, id: string) => {
        const c = citationIndex.get(id);
        if (!c) return "[pendiente de verificar]";
        return c.document_id === "analyst_input" ? "[Nota del analista]" : `[${c.document_name}, ${shortPage(c.page_or_sheet)}]`;
      })
      .replace(/⟦(pendiente de verificar|cita no verificada)⟧/gi, "[pendiente de verificar]")
      .replace(/⟦(?:MISSING_DATA|dato faltante):?\s*([^⟧]*)⟧/gi, "[sin dato: $1]");
    const header = [`> Exportado desde Catalejo Deal Desk el ${today}. Cifras calculadas por el motor determinista.`];
    if (draftNote) header.unshift(`> **${draftNote}**`, ">");
    const blob = new Blob([`${header.join("\n")}\n\n${body}`], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Memo_${slug(view.dossier.company_name)}${isDraft ? "_BORRADOR" : ""}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setAcceptDraft(false);
        }}
      >
        <DialogTrigger asChild>
          <Button>
            <FileDown /> Exportar memo
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Exportar el memo de Comité</DialogTitle>
            <DialogDescription>
              {isDraft
                ? "Hay puntos sin resolver. Puede resolverlos primero o exportar el memo marcado como borrador."
                : "Todo listo: el memo no tiene puntos pendientes."}
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-2">
            {checks.map((c) => (
              <li key={c.label} className={cn("flex items-start gap-2.5 rounded-lg border p-3", !c.ok && "border-amber-300 bg-amber-50")}>
                {c.ok ? (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-positive" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                )}
                <div>
                  <p className="font-medium">{c.label}</p>
                  <p className="text-sm text-muted-foreground">{c.detail}</p>
                </div>
              </li>
            ))}
          </ul>
          {isDraft && (
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
                checked={acceptDraft}
                onChange={(e) => setAcceptDraft(e.target.checked)}
              />
              <span>
                Entiendo que el documento se exportará como <strong>BORRADOR</strong>, con los puntos pendientes señalados.
              </span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!canExport}
              onClick={() => {
                setOpen(false);
                setPrinting(true);
              }}
            >
              <Printer /> Guardar como PDF
            </Button>
            <Button variant="outline" disabled={!canExport} onClick={downloadMarkdown}>
              <Download /> Descargar texto (.md)
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">«Guardar como PDF» abre la ventana de impresión: elija «Guardar como PDF» como destino.</p>
        </DialogContent>
      </Dialog>
      {printing &&
        createPortal(
        <div className="print-only">
          <p className="mb-1 text-xs text-gray-600">
            Catalejo Deal Desk · {today} · Cifras del motor determinista; fuentes entre corchetes.
          </p>
          {draftNote && <p className="mb-3 rounded border border-gray-400 p-2 text-sm font-semibold">{draftNote}</p>}
          <Markdown markdown={view.memo_markdown} variant="print" />
        </div>,
          document.body,
        )}
    </>
  );
}
