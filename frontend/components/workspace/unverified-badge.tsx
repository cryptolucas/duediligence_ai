import { ShieldQuestion } from "lucide-react";

/** Afirmación sin fuente confirmada en el expediente: se muestra, pero nunca como dato verificado. */
export function UnverifiedBadge() {
  return (
    <span
      className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-px align-baseline text-xs font-medium text-amber-900"
      title="Esta afirmación no tiene una fuente confirmada en el expediente. Verifíquela en el documento original antes de usarla."
    >
      <ShieldQuestion className="h-3.5 w-3.5" aria-hidden /> pendiente de verificar
    </span>
  );
}
