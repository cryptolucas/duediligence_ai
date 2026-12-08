"use client";

import { FileText, NotebookPen } from "lucide-react";
import { shortDocName, shortPage } from "@/lib/format";
import type { SourceCitation } from "@/lib/types";
import { cn } from "@/lib/utils";
import { UnverifiedBadge } from "./unverified-badge";
import { useWorkspace } from "./workspace-context";

export function CitationBadge({ id, citation, className }: { id?: string; citation?: SourceCitation; className?: string }) {
  const { citationIndex, openCitations, inspector } = useWorkspace();
  const c = citation ?? (id ? citationIndex.get(id) : undefined);
  if (!c) return <UnverifiedBadge />;
  const active = inspector?.citations[inspector.index]?.citation_id === c.citation_id;
  const analyst = c.document_id === "analyst_input";
  const Icon = analyst ? NotebookPen : FileText;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        openCitations([c]);
      }}
      title={`Ver fuente: “${c.exact_quote}”`}
      className={cn(
        "mx-0.5 inline-flex max-w-[15rem] items-center gap-1 rounded-md border px-1.5 py-px align-baseline text-xs font-medium leading-5 transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : "border-primary/20 bg-accent text-accent-foreground hover:border-primary/60",
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="truncate">{analyst ? "Nota del analista" : `${shortDocName(c.document_name)} · ${shortPage(c.page_or_sheet)}`}</span>
    </button>
  );
}
