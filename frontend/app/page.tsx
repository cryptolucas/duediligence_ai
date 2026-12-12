"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, FolderOpen, Loader2, Plus, Trash2, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { DealSummary, JobStatus } from "@/lib/types";
import { moneyWithUnit } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const dateFmt = new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", year: "numeric" });

function DeleteDialog({ target, onClose, onDeleted }: { target: { id: string; name: string } | null; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [target]);
  async function confirm() {
    if (!target) return;
    setBusy(true);
    try {
      await api.deleteDeal(target.id);
      onDeleted();
      onClose();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>¿Eliminar esta operación?</DialogTitle>
          <DialogDescription>
            Se borrará «{target?.name}» con su análisis, ajustes y conversación. Esta acción no se puede deshacer.
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Trash2 />} Eliminar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function HomePage() {
  const [deals, setDeals] = useState<DealSummary[] | null>(null);
  const [jobs, setJobs] = useState<JobStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<{ id: string; name: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeBefore = 0;
    let failures = 0;
    async function refresh() {
      try {
        const [list, pending] = await Promise.all([api.listDeals(), api.listJobs()]);
        if (cancelled) return;
        failures = 0;
        setDeals(list);
        setJobs(pending);
        setError(null);
        const active = pending.filter((j) => j.status === "QUEUED" || j.status === "RUNNING").length;
        // Mientras haya procesos en curso se refresca; al terminar uno aparece en la lista.
        if (active > 0 || activeBefore > 0) timer = setTimeout(refresh, 3000);
        activeBefore = active;
      } catch (e) {
        if (cancelled) return;
        setError((e as ApiError).message);
        const status = (e as ApiError).status;
        // Un corte de red o un reinicio del servidor es pasajero: se sigue intentando (el aviso se quita al reconectar).
        if (status === 0 || status >= 500) {
          failures += 1;
          timer = setTimeout(refresh, Math.min(30_000, 3000 * 2 ** failures));
        }
      }
    }
    refresh();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [reloadKey]);

  return (
    <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Operaciones</h1>
          <p className="mt-1 text-muted-foreground">Sus expedientes de screening, con cada cifra trazable a su documento.</p>
        </div>
        <Button asChild size="lg">
          <Link href="/deals/new">
            <Plus /> Nueva operación
          </Link>
        </Button>
      </div>

      {error && (
        <Card className="mb-6 flex items-center gap-2 border-destructive/40 bg-destructive/5 p-4 text-destructive">
          <AlertTriangle className="h-5 w-5 shrink-0" /> {error}
        </Card>
      )}

      {jobs.length > 0 && (
        <section className="mb-8 space-y-3">
          <h2 className="section-title">En proceso</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {jobs.map((job) => {
              const failed = job.status === "FAILED";
              return (
                <Card key={job.deal_id} className={cn("relative p-4 transition-colors hover:border-primary/40", failed && "border-destructive/40")}>
                  <Link href={`/deals/${job.deal_id}`} className="block space-y-2.5">
                    <div className="flex items-center justify-between gap-2 pr-6">
                      <span className="flex min-w-0 items-center gap-2 font-medium">
                        {failed ? (
                          <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" />
                        ) : (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                        )}
                        <span className="truncate">{job.document_names[0] ?? job.deal_id}</span>
                      </span>
                      <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{failed ? "Error" : `${job.progress_pct} %`}</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn("h-full rounded-full", failed ? "bg-destructive" : "bg-primary")}
                        style={{ width: `${failed ? 100 : Math.max(job.progress_pct, 3)}%` }}
                      />
                    </div>
                    <p className="line-clamp-2 text-sm text-muted-foreground">{failed ? job.error : job.current_message}</p>
                  </Link>
                  {failed && (
                    <button
                      onClick={() => setToDelete({ id: job.deal_id, name: job.document_names[0] ?? "procesamiento fallido" })}
                      className="absolute right-3 top-3 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      aria-label="Quitar procesamiento fallido"
                      title="Quitar"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </Card>
              );
            })}
          </div>
        </section>
      )}

      {deals === null && !error && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" /> Cargando operaciones…
        </div>
      )}

      {deals?.length === 0 && jobs.length === 0 && (
        <Card className="flex flex-col items-center gap-4 px-6 py-16 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent">
            <FolderOpen className="h-7 w-7 text-primary" />
          </span>
          <div>
            <p className="text-lg font-semibold">Aún no tiene operaciones</p>
            <p className="mt-1 max-w-md text-muted-foreground">
              Cargue el balance de prueba, los estados financieros y el certificado de Cámara de Comercio, o pruebe primero con el caso demo.
            </p>
          </div>
          <Button asChild size="lg">
            <Link href="/deals/new">Empezar</Link>
          </Button>
        </Card>
      )}

      {deals && deals.length > 0 && (
        <section className="space-y-3">
          {jobs.length > 0 && <h2 className="section-title">Listas</h2>}
          <Card className="divide-y overflow-hidden">
            {deals.map((d) => {
              const critical = d.red_flags_by_severity.CRITICAL_DEALBREAKER ?? 0;
              const high = d.red_flags_by_severity.HIGH ?? 0;
              const medium = d.red_flags_by_severity.MEDIUM ?? 0;
              return (
                <div key={d.deal_id} className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-accent/40">
                  <Link href={`/deals/${d.deal_id}`} className="grid min-w-0 flex-1 items-center gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-semibold text-foreground group-hover:text-primary">{d.company_name}</span>
                        {d.all_balances_tie ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-positive" aria-label="Balances cuadrados" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-label="Descuadre contable" />
                        )}
                        {d.llm_mode === "SEED_FALLBACK" && <Badge variant="muted">Demo</Badge>}
                      </div>
                      <div className="mt-0.5 text-sm text-muted-foreground">
                        NIT {d.nit} · {d.periods.join("–").replace(/–.*–/, "–")} · {dateFmt.format(new Date(d.updated_at))}
                      </div>
                    </div>
                    <div className="text-sm">
                      <div className="text-muted-foreground">Ingresos {d.last_period}</div>
                      <div className="font-medium tabular-nums">{moneyWithUnit(d.revenue_last_cop, "COP_M", 1)}</div>
                    </div>
                    <div className="text-sm">
                      <div className="text-muted-foreground">EBITDA ajustado</div>
                      <div className="font-medium tabular-nums">{moneyWithUnit(d.ebitda_adjusted_last_cop, "COP_M", 1)}</div>
                    </div>
                  </Link>
                  <div className="hidden w-40 flex-wrap justify-end gap-1 md:flex">
                    {critical > 0 && <Badge variant="critical">{critical} crítico</Badge>}
                    {high > 0 && <Badge variant="high">{high} alto</Badge>}
                    {medium > 0 && <Badge variant="medium">{medium} medio</Badge>}
                    {critical + high + medium === 0 && <span className="text-sm text-muted-foreground">Sin red flags</span>}
                  </div>
                  <button
                    onClick={() => setToDelete({ id: d.deal_id, name: d.company_name })}
                    className="rounded-md p-2 text-muted-foreground opacity-60 transition hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
                    aria-label={`Eliminar ${d.company_name}`}
                    title="Eliminar"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                  <ChevronRight className="hidden h-5 w-5 text-muted-foreground sm:block" aria-hidden />
                </div>
              );
            })}
          </Card>
        </section>
      )}

      <DeleteDialog target={toDelete} onClose={() => setToDelete(null)} onDeleted={reload} />
    </main>
  );
}
