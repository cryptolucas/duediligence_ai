"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, FileSearch, FileText, LayoutDashboard, Loader2, MessageSquare, ShieldAlert, SlidersHorizontal } from "lucide-react";
import { api, ApiError, type Trm } from "@/lib/api";
import { buildCitationIndex } from "@/lib/citations";
import type { DisplayUnit } from "@/lib/format";
import type { DealView, JobStatus, RecalculateRequest, SourceCitation } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ProcessingView } from "@/components/processing-view";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChatPanel } from "@/components/workspace/chat-panel";
import { DealHeader } from "@/components/workspace/deal-header";
import { EvidenceInspector } from "@/components/workspace/evidence-inspector";
import { FinancialsTab } from "@/components/workspace/financials-tab";
import { MemoTab } from "@/components/workspace/memo-tab";
import { RedFlagsTab } from "@/components/workspace/redflags-tab";
import { SummaryTab } from "@/components/workspace/summary-tab";
import {
  type InspectorState,
  type RecalcResult,
  type SidePanel,
  WorkspaceContext,
  type WorkspaceContextValue,
  type WorkspaceTab,
} from "@/components/workspace/workspace-context";

const FALLBACK_TRM = 4000;
const POLL_MS = 1500;

/**
 * Id de la operación leído de la URL real (/deals/<id>). En el despliegue de un solo servicio el frontend es un sitio
 * estático y todas las operaciones comparten la misma página exportada: useParams devolvería el marcador "_".
 */
function dealIdFromLocation(): string | null {
  const parts = window.location.pathname.split("/").filter(Boolean);
  return parts[0] === "deals" && parts[1] && parts[1] !== "_" ? decodeURIComponent(parts[1]) : null;
}

export function DealPage() {
  const pathname = usePathname();
  const [id, setId] = useState<string | null>(null);
  const [view, setView] = useState<DealView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [unit, setUnit] = useState<DisplayUnit>("COP_M");
  const [trm, setTrm] = useState(FALLBACK_TRM);
  const [trmInfo, setTrmInfo] = useState<Trm | null>(null);
  const [inspector, setInspectorState] = useState<InspectorState | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastRecalcMs, setLastRecalcMs] = useState<number | null>(null);
  const [extraCitations, setExtraCitations] = useState<SourceCitation[]>([]);
  const [tab, setTab] = useState<WorkspaceTab>("summary");
  const [sidePanel, setSidePanel] = useState<SidePanel>("chat");
  const [job, setJob] = useState<JobStatus | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    const current = dealIdFromLocation();
    setId(current);
    setView(null);
    setJob(null);
    setError(current ? null : "El enlace de la operación no es válido.");
  }, [pathname]);

  // TRM oficial del día para presentar en USD; si no responde, el analista la escribe.
  useEffect(() => {
    api
      .trm()
      .then((info) => {
        setTrmInfo(info);
        if (info.available && info.value) setTrm(Math.round(info.value * 100) / 100);
      })
      .catch(() => setTrmInfo(null));
  }, []);

  // Si el deal sigue procesándose en segundo plano, se consulta su estado hasta que termine.
  useEffect(() => {
    if (!id) return;
    const dealId = id;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    async function poll() {
      try {
        const status = await api.getStatus(dealId);
        if (cancelled) return;
        failures = 0;
        setReconnecting(false);
        if (status.status === "DONE") {
          const loaded = await api.getDeal(dealId);
          if (!cancelled) {
            setView(loaded);
            setJob(null);
          }
          return;
        }
        setJob(status);
        if (status.status !== "FAILED") timer = setTimeout(poll, POLL_MS);
      } catch (e) {
        if (cancelled) return;
        const status = (e as ApiError).status;
        if (status === 401) return; // la pantalla del código de acceso recarga la página al validarlo
        if (status === 0 || status >= 500) {
          // Un corte de red o un reinicio del servidor no detiene el seguimiento: el análisis sigue corriendo allá.
          failures += 1;
          setReconnecting(true);
          timer = setTimeout(poll, Math.min(30_000, POLL_MS * 2 ** failures));
        } else {
          setError((e as ApiError).message);
        }
      }
    }
    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [id]);

  useEffect(() => {
    if (view) document.title = `${view.dossier.company_name} · Catalejo`;
  }, [view]);

  const citationIndex = useMemo(
    () => (view ? buildCitationIndex(view.dossier, extraCitations) : new Map<string, SourceCitation>()),
    [view, extraCitations],
  );

  const setInspector = useCallback((state: InspectorState | null) => {
    setInspectorState(state);
    if (state) setSidePanel("evidence");
  }, []);

  const openCitations = useCallback(
    (refs: (string | SourceCitation)[], title?: string) => {
      const resolved = refs
        .map((r) => (typeof r === "string" ? citationIndex.get(r) : r))
        .filter((c): c is SourceCitation => Boolean(c));
      if (resolved.length) setInspector({ citations: resolved, index: 0, title });
    },
    [citationIndex, setInspector],
  );

  const recalc = useCallback(
    async (body: RecalculateRequest, opts: { showError?: boolean } = {}): Promise<RecalcResult> => {
      if (!view) return { ok: false, error: null };
      setBusy(true);
      setActionError(null);
      const started = performance.now();
      try {
        const res = await api.recalculate(view.dossier.deal_id, body);
        setView((prev) =>
          prev
            ? {
                ...prev,
                dossier: { ...prev.dossier, ebitda_adjustments: res.ebitda_adjustments, red_flags: res.red_flags },
                financials: res.financials,
                memo_markdown: res.memo_markdown,
              }
            : prev,
        );
        setLastRecalcMs(performance.now() - started);
        return { ok: true, error: null };
      } catch (e) {
        const message = (e as ApiError).message;
        if (opts.showError !== false) setActionError(message);
        return { ok: false, error: message };
      } finally {
        setBusy(false);
      }
    },
    [view],
  );

  const registerCitations = useCallback((citations: SourceCitation[]) => {
    setExtraCitations((prev) => [...prev, ...citations.filter((c) => !prev.some((p) => p.citation_id === c.citation_id))]);
  }, []);

  if (error) {
    return (
      <main className="mx-auto max-w-xl px-4 py-20 text-center">
        <AlertTriangle className="mx-auto mb-3 h-9 w-9 text-destructive" />
        <p className="mb-5">{error}</p>
        <Button asChild variant="outline">
          <Link href="/">Volver a operaciones</Link>
        </Button>
      </main>
    );
  }
  if (!view && job) {
    return (
      <>
        {reconnecting && (
          <div role="status" className="flex items-center justify-center gap-2 border-b bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Se perdió la conexión con el servidor. El análisis sigue en curso; reintentando…
          </div>
        )}
        <ProcessingView job={job} />
      </>
    );
  }
  if (!view) {
    return (
      <main className="flex h-[calc(100vh-3.5rem)] items-center justify-center gap-2 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
        {reconnecting ? "Sin conexión con el servidor; reintentando…" : "Cargando expediente…"}
      </main>
    );
  }

  const ctx: WorkspaceContextValue = {
    view,
    citationIndex,
    unit,
    trm,
    trmInfo,
    setUnit,
    setTrm,
    inspector,
    setInspector,
    openCitations,
    recalc,
    busy,
    lastRecalcMs,
    registerCitations,
    tab,
    setTab,
    sidePanel,
    setSidePanel,
  };
  const activeFlags = view.dossier.red_flags.filter((f) => f.status === "ACTIVE").length;

  return (
    <WorkspaceContext.Provider value={ctx}>
      <main className="grid lg:h-[calc(100vh-3.5rem)] lg:grid-cols-[minmax(0,1fr)_minmax(340px,26rem)]">
        <section className="min-h-0 overflow-y-auto">
          <DealHeader />
          <div className="mx-auto max-w-5xl px-4 pb-16 pt-4 sm:px-6">
            {actionError && (
              <p className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {actionError}
              </p>
            )}
            <Tabs value={tab} onValueChange={(v) => setTab(v as WorkspaceTab)}>
              <div className="-mx-1 overflow-x-auto px-1 pb-1">
                <TabsList>
                  <TabsTrigger value="summary">
                    <LayoutDashboard /> Resumen
                  </TabsTrigger>
                  <TabsTrigger value="memo">
                    <FileText /> Memo
                  </TabsTrigger>
                  <TabsTrigger value="financials">
                    <SlidersHorizontal /> Financieros
                  </TabsTrigger>
                  <TabsTrigger value="flags">
                    <ShieldAlert /> Riesgos
                    {activeFlags > 0 && (
                      <span className="ml-0.5 rounded-full bg-destructive/10 px-1.5 text-xs font-semibold text-destructive">{activeFlags}</span>
                    )}
                  </TabsTrigger>
                </TabsList>
              </div>
              <TabsContent value="summary">
                <SummaryTab />
              </TabsContent>
              <TabsContent value="memo">
                <MemoTab />
              </TabsContent>
              <TabsContent value="financials">
                <FinancialsTab />
              </TabsContent>
              <TabsContent value="flags">
                <RedFlagsTab />
              </TabsContent>
            </Tabs>
          </div>
        </section>
        <aside className="flex min-h-0 flex-col border-l bg-card max-lg:h-[85vh] max-lg:border-t print:hidden">
          <div className="flex gap-1 border-b p-2" role="tablist" aria-label="Panel lateral">
            {(
              [
                { id: "chat", icon: MessageSquare, label: "Chat" },
                { id: "evidence", icon: FileSearch, label: "Evidencia" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={sidePanel === item.id}
                onClick={() => setSidePanel(item.id)}
                className={cn(
                  "flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                  sidePanel === item.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
                )}
              >
                <item.icon className="h-4 w-4" /> {item.label}
                {item.id === "evidence" && inspector && sidePanel !== "evidence" && <span className="h-2 w-2 rounded-full bg-amber-500" />}
              </button>
            ))}
          </div>
          {/* Ambos paneles quedan montados para no perder la conversación ni la página abierta al alternar. */}
          <div className={cn("min-h-0 flex-1", sidePanel !== "chat" && "hidden")}>
            <ChatPanel />
          </div>
          <div className={cn("min-h-0 flex-1", sidePanel !== "evidence" && "hidden")}>
            <EvidenceInspector />
          </div>
        </aside>
      </main>
    </WorkspaceContext.Provider>
  );
}
