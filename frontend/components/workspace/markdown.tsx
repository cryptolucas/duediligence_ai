"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CircleHelp } from "lucide-react";
import { prepareMarkdown } from "@/lib/citations";
import { shortPage } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CitationBadge } from "./citation-badge";
import { UnverifiedBadge } from "./unverified-badge";
import { useWorkspace } from "./workspace-context";

const METRIC_LABEL: Record<string, string> = {
  revenue: "ingresos",
  ebitda_adjusted: "EBITDA ajustado",
  ebitda_reported: "EBITDA reportado",
  net_debt: "deuda neta",
  cash: "caja",
};

function missingLabel(token: string): string {
  const parts = decodeURIComponent(token).split(":");
  const metric = parts[0] === "metric" ? METRIC_LABEL[parts[1]] ?? parts[1]?.replace(/_/g, " ") : null;
  return metric ? `${metric}${parts[2] ? ` ${parts[2]}` : ""}` : "dato";
}

function MissingBadge({ token }: { token: string }) {
  const label = missingLabel(token);
  return (
    <span
      className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-px align-baseline text-xs font-medium text-amber-900"
      title={`El motor no pudo calcular este valor (${decodeURIComponent(token)}): falta información en los documentos.`}
    >
      <CircleHelp className="h-3.5 w-3.5" aria-hidden /> sin dato: {label}
    </span>
  );
}

function PrintCitation({ id }: { id: string }) {
  const { citationIndex } = useWorkspace();
  const c = citationIndex.get(id);
  if (!c) return null;
  const text = c.document_id === "analyst_input" ? "Nota del analista" : `${c.document_name.replace(/\.[a-z0-9]+$/i, "")}, ${shortPage(c.page_or_sheet)}`;
  return <span className="text-[0.8em] text-muted-foreground">[{text}]</span>;
}

/** Markdown con badges de cita clicables ([[cite:id]] -> badge que abre el inspector de evidencia). */
export function Markdown({ markdown, className, variant = "screen" }: { markdown: string; className?: string; variant?: "screen" | "print" }) {
  return (
    <div className={cn("memo", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // El memo y el chat salen de documentos de terceros: una imagen apuntando a otro sitio se cargaría sola en el
        // navegador del analista y podría sacar datos en su URL. El producto no usa imágenes en estos textos.
        disallowedElements={["img"]}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith("#cite-")) {
              const id = href.slice("#cite-".length);
              return variant === "print" ? <PrintCitation id={id} /> : <CitationBadge id={id} />;
            }
            if (href === "#flag-unverified") return variant === "print" ? <em>[pendiente de verificar]</em> : <UnverifiedBadge />;
            if (href?.startsWith("#flag-missing-")) {
              const token = href.slice("#flag-missing-".length);
              return variant === "print" ? <em>[sin dato: {missingLabel(token)}]</em> : <MissingBadge token={token} />;
            }
            return (
              <a href={href} target="_blank" rel="noreferrer" className="text-primary underline">
                {children}
              </a>
            );
          },
        }}
      >
        {prepareMarkdown(markdown)}
      </ReactMarkdown>
    </div>
  );
}
