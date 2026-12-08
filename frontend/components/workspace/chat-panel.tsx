"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Loader2, SendHorizontal, ShieldCheck, ShieldQuestion } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { countUnresolved } from "@/lib/citations";
import type { ChatHistoryEntry } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Markdown } from "./markdown";
import { useWorkspace } from "./workspace-context";

function VerificationNote({ content }: { content: string }) {
  const { unverified } = countUnresolved(content);
  const cited = /\[\[cite:/.test(content);
  if (unverified > 0) {
    return (
      <span className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-amber-800">
        <ShieldQuestion className="h-3.5 w-3.5" /> Contiene {unverified} dato(s) pendientes de verificar
      </span>
    );
  }
  if (!cited) return null;
  return (
    <span className="mt-2 inline-flex items-center gap-1 text-xs text-positive">
      <ShieldCheck className="h-3.5 w-3.5" /> Fuentes verificadas en el expediente
    </span>
  );
}

export function ChatPanel() {
  const { view, registerCitations } = useWorkspace();
  const [messages, setMessages] = useState<ChatHistoryEntry[]>(view.chat_history);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const suggestions = useMemo(() => {
    const pending = view.dossier.ebitda_adjustments.find((a) => a.status === "PENDING_REVIEW");
    const accepted = view.dossier.ebitda_adjustments.find((a) => a.status === "ACCEPTED");
    const out = ["Dame un resumen del expediente en 5 puntos"];
    if (accepted) out.push(`¿Qué pasa con el EBITDA si rechazamos «${accepted.title}»?`);
    if (pending) out.push(`¿De dónde sale el ajuste «${pending.title}»?`);
    out.push("¿Cuáles son los riesgos más graves y qué documento los respalda?");
    return out.slice(0, 4);
  }, [view.dossier.ebitda_adjustments]);

  useEffect(() => {
    // Solo se desplaza el contenedor del chat (scrollIntoView movería toda la página en móvil).
    const box = scrollRef.current;
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  }, [messages, sending]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || sending) return;
    setInput("");
    setError(null);
    setMessages((prev) => [...prev, { role: "user", content: message }]);
    setSending(true);
    try {
      const response = await api.chat(view.dossier.deal_id, message);
      registerCitations(response.citations);
      setMessages((prev) => [...prev, { role: "assistant", content: response.answer_markdown, mode: response.mode }]);
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {messages.length === 0 && (
          <div className="space-y-3">
            <div className="rounded-lg bg-muted/60 p-3 text-sm">
              <p className="font-medium">Pregunte sobre el expediente</p>
              <p className="mt-0.5 text-muted-foreground">
                Busco la fuente de cada dato y simulo escenarios de EBITDA con el motor. Lo que no tenga fuente lo marco como «pendiente de
                verificar».
              </p>
            </div>
            {suggestions.map((s) => (
              <button
                key={s}
                onClick={() => send(s)}
                className="block w-full rounded-lg border bg-card px-3 py-2.5 text-left text-sm transition-colors hover:border-primary/40 hover:bg-accent"
              >
                {s}
              </button>
            ))}
          </div>
        )}
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="flex justify-end">
              <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm text-primary-foreground">
                {m.content}
              </p>
            </div>
          ) : (
            <div key={i} className="flex gap-2.5">
              <div className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted">
                <Bot className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border bg-card px-3.5 py-2.5">
                <Markdown markdown={m.content} className="[&_p]:my-1.5 [&_p]:text-sm [&_p]:leading-6 [&_li]:text-sm [&_table]:text-xs" />
                <div className="flex flex-wrap items-center gap-x-3">
                  <VerificationNote content={m.content} />
                  {m.mode && (
                    <span className="mt-2 text-xs text-muted-foreground">{m.mode === "LLM" ? "IA + motor determinista" : "Motor determinista"}</span>
                  )}
                </div>
              </div>
            </div>
          ),
        )}
        {sending && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Consultando el expediente…
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
      <form
        className={cn("flex items-end gap-2 border-t bg-card p-3")}
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <Textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(input);
            }
          }}
          placeholder="Escriba su pregunta… (Enter para enviar)"
          className="max-h-40 min-h-[44px] resize-none"
          rows={1}
          aria-label="Pregunta para el expediente"
        />
        <Button type="submit" size="icon" className="h-11 w-11 shrink-0" disabled={sending || !input.trim()} aria-label="Enviar">
          <SendHorizontal />
        </Button>
      </form>
    </div>
  );
}
