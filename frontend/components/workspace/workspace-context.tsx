"use client";

import { createContext, useContext } from "react";
import type { Trm } from "@/lib/api";
import type { DisplayUnit } from "@/lib/format";
import type { DealView, RecalculateRequest, SourceCitation } from "@/lib/types";

export interface InspectorState {
  citations: SourceCitation[];
  index: number;
  title?: string;
}

export interface RecalcResult {
  ok: boolean;
  error: string | null;
}

export type WorkspaceTab = "summary" | "memo" | "financials" | "flags";
export type SidePanel = "chat" | "evidence";

export interface WorkspaceContextValue {
  view: DealView;
  citationIndex: Map<string, SourceCitation>;
  unit: DisplayUnit;
  trm: number;
  /** TRM oficial del día (si se pudo consultar). */
  trmInfo: Trm | null;
  setUnit: (u: DisplayUnit) => void;
  setTrm: (t: number) => void;
  inspector: InspectorState | null;
  setInspector: (s: InspectorState | null) => void;
  /** Abre en el inspector una o varias citas (por id o por objeto). */
  openCitations: (refs: (string | SourceCitation)[], title?: string) => void;
  /**
   * Recalcula y guarda. Devuelve el error del servidor en vez de lanzarlo; con `showError: false` no lo pinta en la
   * página (para mostrarlo dentro de un diálogo, que tapa la página).
   */
  recalc: (body: RecalculateRequest, opts?: { showError?: boolean }) => Promise<RecalcResult>;
  busy: boolean;
  lastRecalcMs: number | null;
  registerCitations: (citations: SourceCitation[]) => void;
  tab: WorkspaceTab;
  setTab: (t: WorkspaceTab) => void;
  sidePanel: SidePanel;
  setSidePanel: (p: SidePanel) => void;
}

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace debe usarse dentro de WorkspaceContext");
  return ctx;
}
