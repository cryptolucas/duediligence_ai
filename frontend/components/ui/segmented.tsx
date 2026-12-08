"use client";

import { cn } from "@/lib/utils";

export interface SegmentOption<T extends string> {
  id: T;
  label: string;
  count?: number;
}

/** Sub-navegación compacta dentro de una pestaña: muestra una sección a la vez para no saturar la pantalla. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="tablist" aria-label={ariaLabel} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.id}
          role="tab"
          aria-selected={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors",
            value === o.id ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground",
          )}
        >
          {o.label}
          {o.count !== undefined && o.count > 0 && (
            <span className={cn("rounded-full px-1.5 text-xs", value === o.id ? "bg-white/20" : "bg-muted text-foreground")}>{o.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}
