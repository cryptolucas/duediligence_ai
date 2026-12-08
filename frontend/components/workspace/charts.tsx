"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Gráficos ligeros en SVG (sin dependencias). Paleta validada para daltonismo (blue / aqua / orange) y
 * etiquetas directas en cada barra: el color nunca es el único canal (los valores llevan signo).
 */
export const CHART_COLORS = { level: "#257de0", up: "#00b894", down: "#f47230" } as const;

interface Tooltip {
  x: number;
  y: number;
  title: string;
  lines: string[];
}

function ChartTooltip({ tip }: { tip: Tooltip | null }) {
  if (!tip) return null;
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md border bg-card px-2.5 py-1.5 text-xs shadow-md"
      style={{ left: tip.x, top: tip.y - 8 }}
    >
      <div className="font-semibold">{tip.title}</div>
      {tip.lines.map((l) => (
        <div key={l} className="tabular-nums text-muted-foreground">
          {l}
        </div>
      ))}
    </div>
  );
}

/** Ruta de una barra vertical con esquinas de 4 px solo en el extremo de datos (base cuadrada). */
function barPath(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const f = value / exp;
  const steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  return (steps.find((st) => f <= st) ?? 10) * exp;
}

export interface BarDatum {
  label: string;
  value: number | null;
  /** Texto de la etiqueta sobre la barra (ya formateado). */
  display: string;
  /** Línea secundaria opcional bajo la etiqueta (ej. margen). */
  sub?: string;
  tooltip: string[];
}

/** Barras verticales de una sola serie (evolución por año). */
export function BarChart({ data, ariaLabel }: { data: BarDatum[]; ariaLabel: string }) {
  const [tip, setTip] = useState<Tooltip | null>(null);
  const W = 360;
  const H = 200;
  const pad = { top: 40, bottom: 28, left: 8, right: 8 };
  const max = niceMax(Math.max(0, ...data.map((d) => d.value ?? 0)));
  const plotH = H - pad.top - pad.bottom;
  const band = (W - pad.left - pad.right) / Math.max(1, data.length);
  const barW = Math.min(24 * 1.6, band * 0.45);
  return (
    <div className="relative" onMouseLeave={() => setTip(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={ariaLabel}>
        {[0, 0.5, 1].map((t) => (
          <line
            key={t}
            x1={pad.left}
            x2={W - pad.right}
            y1={pad.top + plotH * (1 - t)}
            y2={pad.top + plotH * (1 - t)}
            stroke="hsl(var(--border))"
            strokeWidth={1}
            strokeDasharray={t === 0 ? undefined : "3 4"}
          />
        ))}
        {data.map((d, i) => {
          const cx = pad.left + band * i + band / 2;
          const h = d.value && d.value > 0 ? (d.value / max) * plotH : 0;
          const y = pad.top + plotH - h;
          return (
            <g key={d.label}>
              {h > 0 && <path d={barPath(cx - barW / 2, y, barW, h)} fill={CHART_COLORS.level} />}
              <text x={cx} y={y - (d.sub ? 20 : 7)} textAnchor="middle" className="fill-foreground text-[13px] font-semibold tabular-nums">
                {d.display}
              </text>
              {d.sub && (
                <text x={cx} y={y - 6} textAnchor="middle" className="fill-muted-foreground text-[11px] tabular-nums">
                  {d.sub}
                </text>
              )}
              <text x={cx} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-[12px]">
                {d.label}
              </text>
              {/* Zona de hover más grande que la barra */}
              <rect
                x={cx - band / 2}
                y={pad.top - 30}
                width={band}
                height={plotH + 30}
                fill="transparent"
                onMouseMove={(e) => {
                  const box = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                  setTip({ x: (cx / W) * box.width, y: (y / H) * box.height, title: d.label, lines: d.tooltip });
                }}
              />
            </g>
          );
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  );
}

export interface BridgeStep {
  label: string;
  /** Monto del paso (los totales son niveles absolutos). */
  value: number;
  kind: "total" | "delta";
  display: string;
  hint?: string;
}

/** Puente (waterfall) horizontal: EBITDA reportado → ajustes aceptados → EBITDA ajustado. */
export function BridgeChart({ steps, ariaLabel }: { steps: BridgeStep[]; ariaLabel: string }) {
  let running = 0;
  const rows = steps.map((s) => {
    if (s.kind === "total") {
      running = s.value;
      return { ...s, start: 0, end: s.value };
    }
    const start = running;
    running += s.value;
    return { ...s, start, end: running };
  });
  const lo = Math.min(0, ...rows.map((r) => Math.min(r.start, r.end)));
  const hi = Math.max(0, ...rows.map((r) => Math.max(r.start, r.end)));
  const span = hi - lo || 1;
  const pct = (v: number) => ((v - lo) / span) * 100;

  return (
    <div role="img" aria-label={ariaLabel} className="space-y-3">
      {rows.map((r, i) => {
        const left = pct(Math.min(r.start, r.end));
        const width = Math.max(0.6, Math.abs(pct(r.end) - pct(r.start)));
        const color = r.kind === "total" ? CHART_COLORS.level : r.value >= 0 ? CHART_COLORS.up : CHART_COLORS.down;
        return (
          <div key={`${r.label}-${i}`} className="space-y-1 text-sm" title={r.hint}>
            <div className="flex items-baseline justify-between gap-3">
              <span className={cn("min-w-0 truncate", r.kind === "total" ? "font-semibold" : "text-muted-foreground")}>{r.label}</span>
              <span className={cn("shrink-0 tabular-nums", r.kind === "total" && "font-semibold")}>{r.display}</span>
            </div>
            <div className="relative h-3 rounded-full bg-muted/60">
              <div className="absolute inset-y-0 rounded-[4px]" style={{ left: `${left}%`, width: `${width}%`, backgroundColor: color }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
