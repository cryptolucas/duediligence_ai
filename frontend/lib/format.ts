// Formato de presentación (es-CO). La aritmética financiera vive en el backend; aquí solo
// se cambian unidades de visualización (COP millones / USD con una TRM explícita).

export type DisplayUnit = "COP_M" | "USD";

const nf = (digits: number) =>
  new Intl.NumberFormat("es-CO", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function formatMoney(valueCop: number | null | undefined, unit: DisplayUnit, trm: number, opts: { parens?: boolean } = {}): string {
  if (valueCop === null || valueCop === undefined || Number.isNaN(valueCop)) return "n/d";
  const scaled = unit === "COP_M" ? valueCop / 1_000_000 : valueCop / trm / 1_000_000;
  const digits = unit === "COP_M" ? 0 : 2;
  const text = nf(digits).format(Math.abs(scaled));
  if (scaled < 0) return opts.parens ? `(${text})` : `-${text}`;
  return text;
}

export function moneyWithUnit(valueCop: number | null | undefined, unit: DisplayUnit, trm: number): string {
  const body = formatMoney(valueCop, unit, trm);
  if (body === "n/d") return body;
  return unit === "COP_M" ? `COP ${body} M` : `USD ${body} M`;
}

/**
 * Lee un número como lo escribe una persona, en formato colombiano o anglosajón:
 * "1.500" = 1500, "1.500,75" = 1500.75, "1,5" = 1.5, "1500.75" = 1500.75, "-120" o "(120)" = -120.
 * Devuelve null si el texto no es un número. `Number("1.500")` daría 1,5: mil veces menos.
 */
export function parseLocaleNumber(text: string): number | null {
  let s = text.replace(/\s|\$|COP/gi, "");
  let negative = false;
  if (/^\(.+\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  const grouped = (sep: string) => new RegExp(`^[1-9]\\d{0,2}(\\${sep}\\d{3})+$`).test(s);
  if (lastDot >= 0 && lastComma >= 0) {
    // Con ambos separadores, el último es el decimal.
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = grouped(",") ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (lastDot >= 0 && grouped(".")) {
    s = s.replace(/\./g, "");
  }
  const value = Number(s);
  if (!Number.isFinite(value)) return null;
  return negative ? -value : value;
}

/** Valor en pesos completos, para confirmar lo que se interpretó de un campo: "COP 1.500.000.000". */
export function formatCopFull(valueCop: number): string {
  return `COP ${valueCop < 0 ? "-" : ""}${nf(0).format(Math.abs(valueCop))}`;
}

export function unitLabel(unit: DisplayUnit): string {
  return unit === "COP_M" ? "COP millones" : "USD millones";
}

export function formatPct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined) return "n/d";
  return `${nf(digits).format(value)} %`;
}

export function formatMultiple(value: number | null | undefined): string {
  if (value === null || value === undefined) return "n/s";
  return `${nf(2).format(value)}x`;
}

export function formatDays(value: number | null | undefined): string {
  if (value === null || value === undefined) return "n/d";
  return nf(0).format(value);
}

export function shortDocName(name: string): string {
  const base = name.replace(/\.(pdf|xlsx|xlsm|csv)$/i, "");
  return base.length > 20 ? `${base.slice(0, 18)}…` : base;
}

export function shortPage(page: string): string {
  return page.replace(/^Página\s+/i, "Pág. ");
}

export const SEVERITY_LABEL = { CRITICAL_DEALBREAKER: "Crítico", HIGH: "Alto", MEDIUM: "Medio" } as const;
export const DOMAIN_LABEL = {
  FINANCIAL: "Financiero",
  CORPORATE_LEGAL: "Societario / legal",
  TAX_AND_CONTINGENCIES: "Tributario y contingencias",
  COMMERCIAL_MARKET: "Comercial / mercado",
} as const;
export const ADJ_CATEGORY_LABEL = {
  OWNER_COMPENSATION: "Compensación de socios",
  RELATED_PARTY_RENT: "Arriendo a vinculados",
  NON_RECURRING_LEGAL: "Legal no recurrente",
  PERSONAL_EXPENSES: "Gastos personales",
  OTHER: "Otro",
} as const;
export const MODE_LABEL = {
  CLOUD_API: "LLM en la nube",
  LOCAL_OLLAMA: "LLM local (Ollama)",
  SEED_FALLBACK: "Caso demo",
  RULES_FALLBACK: "Reglas deterministas",
} as const;
