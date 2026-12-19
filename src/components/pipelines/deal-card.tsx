"use client";

import type { Deal, PipelineStage } from "@/types";
import type { BoardDeal } from "@/lib/pipelines/follow-ups";
import Link from "next/link";
import { ArrowUpRight, Calendar, Check, MessageSquare, X } from "lucide-react";
import { formatCurrency } from "@/lib/currency";
import { useFormatter, useTranslations } from "next-intl";

interface DealCardProps {
  deal: BoardDeal;
  stage: PipelineStage | null;
  onEdit: (deal: Deal) => void;
  isOverlay?: boolean;
}

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function initials(name?: string, fallback?: string) {
  const source = (name || fallback || "?").trim();
  if (!source) return "?";
  return source.charAt(0).toUpperCase();
}

export function DealCard({ deal, stage, onEdit, isOverlay }: DealCardProps) {
  const t = useTranslations("Pipelines.card");
  const format = useFormatter();
  const reasons = useTranslations("Pipelines.reasons");
  const reply = deal.pipeline_reply;
  const followUp = deal.followUp;
  const contactLabel = (deal.contact?.name !== deal.title && deal.contact?.name)
    || deal.contact?.phone || deal.contact?.wa_username || deal.contact?.name || t("noContact");
  const assigneeLabel = deal.assignee?.full_name || null;

  return (
    <div
      className={`group relative w-full rounded-xl border border-border/50 bg-muted/70 pl-4 pr-3 py-3 shadow-sm transition-all ${
        isOverlay
          ? "shadow-xl"
          : "hover:-translate-y-0.5 hover:border-border hover:bg-muted hover:shadow-lg"
      }`}
    >
      {/* 4px left accent bar using stage color */}
      <span
        aria-hidden
        className="absolute left-0 top-0 h-full w-1 rounded-l-xl"
        style={{ backgroundColor: stage?.color ?? "#94a3b8" }}
      />

      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          className="min-w-0 flex-1 cursor-pointer text-left text-sm font-semibold leading-snug break-words text-foreground after:absolute after:inset-0 after:rounded-xl"
          onClick={() => { if (!isOverlay) onEdit(deal); }}
        >
          {deal.title}
        </button>
        {deal.status === "won" && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
            <Check className="h-3 w-3" />
            {t("won")}
          </span>
        )}
        {deal.status === "lost" && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-400">
            <X className="h-3 w-3" />
            {t("lost")}
          </span>
        )}
      </div>

      {/* Contact row */}
      <div className="mt-2 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-foreground">
          {initials(deal.contact?.name, deal.contact?.phone)}
        </span>
        <span className="truncate text-xs text-muted-foreground">{contactLabel}</span>
      </div>

      {reply && followUp && (
        <div className="mt-2 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
            <span className={followUp === "lead"
              ? "rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
              : "rounded-md bg-status-serious/15 px-1.5 py-0.5 font-medium text-status-serious"}>
              {reasons(followUp)}
            </span>
            <time dateTime={reply.receivedAt} className="text-muted-foreground">
              {format.dateTime(new Date(reply.receivedAt), { day: "numeric", month: "short" })}
            </time>
          </div>
          <p className="line-clamp-2 text-xs leading-relaxed break-words text-foreground/85" dir="auto">
            {reply.preview}
          </p>
        </div>
      )}

      <div className="mt-2 flex items-center justify-between">
        <span className="text-sm font-bold text-primary">
          {formatCurrency(deal.value, deal.currency)}
        </span>
        {deal.expected_close_date && (
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Calendar className="h-3 w-3" />
            {formatDate(deal.expected_close_date)}
          </span>
        )}
      </div>

      {(assigneeLabel || reply) && (
        <div className="mt-2 flex items-center justify-between gap-2">
          {reply && followUp !== "declined" && !isOverlay && (
            <Link
              className="relative inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary hover:underline"
              href={`/inbox?c=${reply.conversationId}`}
              prefetch={false}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <MessageSquare className="size-3.5" />
              {t("openChat")}
              <ArrowUpRight className="size-3" />
            </Link>
          )}
          <span
            className="ml-auto truncate text-xs text-muted-foreground"
          >
            {assigneeLabel || t("unassigned")}
          </span>
        </div>
      )}
    </div>
  );
}
