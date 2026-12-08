"use client";

import { Info } from "lucide-react";
import { countUnresolved } from "@/lib/citations";
import { Card } from "@/components/ui/card";
import { Markdown } from "./markdown";
import { useWorkspace } from "./workspace-context";

export function MemoTab() {
  const { view, unit } = useWorkspace();
  const { unverified, missing } = countUnresolved(view.memo_markdown);
  return (
    <div className="space-y-3">
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Las cifras las calcula el motor y se actualizan al aceptar o rechazar ajustes. Haga clic en una fuente para ver el texto original.
          {unit === "USD" && " El memo se presenta en COP."}
          {(unverified > 0 || missing > 0) && (
            <strong className="font-medium text-amber-800">
              {" "}
              Revise {unverified > 0 && `${unverified} afirmación(es) pendientes de verificar`}
              {unverified > 0 && missing > 0 && " y "}
              {missing > 0 && `${missing} cifra(s) sin dato`} antes de exportar.
            </strong>
          )}
        </span>
      </p>
      <Card className="px-6 py-7 sm:px-10">
        <Markdown markdown={view.memo_markdown} />
      </Card>
    </div>
  );
}
