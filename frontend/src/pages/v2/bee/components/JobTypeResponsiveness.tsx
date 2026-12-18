import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Columns2, ScatterChart, BarChart3, X } from "lucide-react";
import { InfoTip } from "./InfoTip";
import { CHART_INFO } from "./chartInfo";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type OutcomeKey =
  | "warranty"
  | "newJob"
  | "needsHuman"
  | "other"
  | "otherCoverage"
  | "notInterested"
  | "doNotCall";

export interface JobTypeStat {
  name: string;
  dialed: number;
  /** 0–100 */
  answerRate: number;
  /** 0–100 */
  interestRate: number;
  /** counts or shares of answered calls – normalised internally */
  outcomes: Partial<Record<OutcomeKey, number>>;
}

interface Props {
  data: JobTypeStat[];
  rangeLabel?: string;
  onRangeClick?: () => void;
  renderRangeControl?: (button: React.ReactNode) => React.ReactNode;
  /** job types with fewer dials than this are flagged and excluded from best/worst */
  minSample?: number;
}

/* ------------------------------------------------------------------ */
/* Outcome config — grouped by sentiment so the bars read left→right   */
/* from good to bad                                                    */
/* ------------------------------------------------------------------ */

const OUTCOMES: { key: OutcomeKey; label: string; color: string; group: "Positive" | "Neutral" | "Negative" }[] = [
  { key: "warranty", label: "Warranty plan", color: "#15803d", group: "Positive" },
  { key: "newJob", label: "New job", color: "#4ade80", group: "Positive" },
  { key: "needsHuman", label: "Needs a human", color: "#f59e0b", group: "Neutral" },
  { key: "other", label: "Other", color: "#cbd5e1", group: "Neutral" },
  { key: "otherCoverage", label: "Has other coverage", color: "#fca5a5", group: "Negative" },
  { key: "notInterested", label: "Not interested", color: "#ef4444", group: "Negative" },
  { key: "doNotCall", label: "Do not call", color: "#991b1b", group: "Negative" },
];

const POSITIVE: OutcomeKey[] = ["warranty", "newJob"];

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const pct = (n: number) => `${Math.round(n)}%`;

function shares(o: JobTypeStat["outcomes"]) {
  const total = OUTCOMES.reduce((s, { key }) => s + (o[key] ?? 0), 0) || 1;
  return OUTCOMES.map((c) => ({ ...c, share: ((o[c.key] ?? 0) / total) * 100 })).filter((s) => s.share > 0);
}

function positiveShare(o: JobTypeStat["outcomes"]) {
  return shares(o)
    .filter((s) => POSITIVE.includes(s.key))
    .reduce((a, s) => a + s.share, 0);
}

/** reach × warmth – one number to rank on */
const score = (d: JobTypeStat) => (d.answerRate / 100) * (d.interestRate / 100);

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setW(e.contentRect.width);
    });
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/* ------------------------------------------------------------------ */
/* Main component                                                      */
/* ------------------------------------------------------------------ */

const QUADRANT_SPLIT = { x: 50, y: 50 };

type View = "split" | "matrix" | "breakdown";

export default function JobTypeResponsiveness({
  data,
  rangeLabel = "last 30 days",
  onRangeClick,
  renderRangeControl,
  minSample = 5,
}: Props) {
  const [view, setView] = useState<View>("split");
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const active = hovered ?? pinned;

  const totalDialed = data.reduce((s, d) => s + d.dialed, 0);

  // Best / worst only among job types with enough volume. Fixes the
  // "most = least" case when everything else is low-sample or tied.
  const { best, worst } = useMemo(() => {
    const ranked = data.filter((d) => d.dialed >= minSample).sort((a, b) => score(b) - score(a));
    return {
      best: ranked[0],
      worst: ranked.length > 1 ? ranked[ranked.length - 1] : undefined,
    };
  }, [data, minSample]);

  // Fixed 50% / 50% midpoint for equal quadrant split lines and classification
  const avg = QUADRANT_SPLIT;

  const activeRow = data.find((d) => d.name === active);

  const hoverProps = {
    active,
    pinned,
    onHover: setHovered,
    onToggle: (n: string) => setPinned((p) => (p === n ? null : n)),
    minSample,
  };

  const rangeButton = (
    <button
      type="button"
      onClick={onRangeClick}
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-text-secondary transition-colors hover:bg-slate-100 hover:text-text-primary"
    >
      {rangeLabel}
      <ChevronDown className="h-3 w-3 opacity-70" />
    </button>
  );

  return (
    <section className="rounded-2xl border border-border/80 bg-surface-light p-5 shadow-sm">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-bold tracking-[-0.01em] text-text-primary">Job type responsiveness</h3>

        <div className="flex items-center gap-3">
          <ViewToggle view={view} onChange={setView} />
          {renderRangeControl ? renderRangeControl(rangeButton) : rangeButton}
        </div>
      </header>

      {/* KPI strip — inline, divided, no boxes */}
      <dl className="mt-4 grid grid-cols-1 divide-y divide-border/60 border-y border-border/60 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <Kpi
          label="Most responsive"
          value={best?.name ?? "—"}
          sub={best && `${pct(best.answerRate)} answered · ${pct(best.interestRate)} interested`}
          tone="good"
          onClick={best ? () => setPinned(best.name) : undefined}
        />
        <Kpi
          label="Least responsive"
          value={worst?.name ?? "Not enough data"}
          sub={
            worst
              ? `${pct(worst.answerRate)} answered · ${pct(worst.interestRate)} interested`
              : `Needs 2+ job types with ≥${minSample} dials`
          }
          tone="bad"
          onClick={worst ? () => setPinned(worst.name) : undefined}
        />
        <Kpi label="Jobs dialed" value={String(totalDialed)} sub={`Across ${data.length} job types`} />
      </dl>

      {/* Charts — share one surface, split by a hairline */}
      <div
        className={
          view === "split"
            ? "mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-0 lg:divide-x lg:divide-border/60"
            : "mt-5"
        }
      >
        {view !== "breakdown" && (
          <div className={view === "split" ? "lg:pr-6" : ""}>
            <PaneTitle title="Responsiveness matrix" info={CHART_INFO.responsivenessMatrix} />
            <Matrix data={data} avg={avg} tall={view === "matrix"} {...hoverProps} />
          </div>
        )}

        {view !== "matrix" && (
          <div className={view === "split" ? "flex flex-col lg:pl-6" : ""}>
            <PaneTitle title="Outcome breakdown" info={CHART_INFO.outcomeBreakdown} />
            <Breakdown data={data} stretch={view === "split"} {...hoverProps} />
          </div>
        )}
      </div>

      {/* Full-width detail panel */}
      <DetailPanel
        data={data}
        avg={avg}
        activeRow={activeRow}
        isPinned={Boolean(activeRow && pinned === activeRow.name)}
        onClearPin={() => setPinned(null)}
      />
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

function ViewToggle({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const items: { v: View; icon: typeof Columns2; label: string }[] = [
    { v: "split", icon: Columns2, label: "Both" },
    { v: "matrix", icon: ScatterChart, label: "Matrix" },
    { v: "breakdown", icon: BarChart3, label: "Breakdown" },
  ];
  return (
    <div role="tablist" className="inline-flex items-center rounded-xl bg-[#F1F5F9] dark:bg-muted p-1">
      {items.map(({ v, icon: Icon, label }) => (
        <button
          key={v}
          role="tab"
          aria-selected={view === v}
          onClick={() => onChange(v)}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
            view === v ? "bg-white text-text-primary shadow-sm" : "text-text-secondary hover:text-text-primary"
          }`}
        >
          <Icon className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
  onClick,
}: {
  label: string;
  value: string;
  sub?: string | false;
  tone?: "good" | "bad";
  onClick?: () => void;
}) {
  const dotColor = tone === "good" ? "#10B981" : tone === "bad" ? "#EF4444" : "#CBD5E1";
  return (
    <div
      onClick={onClick}
      className={`px-0 py-3.5 sm:px-5 sm:first:pl-0 ${onClick ? "cursor-pointer rounded-md hover:bg-[#F8FAFC] dark:hover:bg-muted/40" : ""}`}
    >
      <dt className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
        <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
        {label}
      </dt>
      <dd className="mt-1 text-base font-semibold tracking-[-0.01em] text-text-primary">{value}</dd>
      {sub && <dd className="mt-0.5 text-xs text-text-secondary">{sub}</dd>}
    </div>
  );
}

function PaneTitle({ title, info }: { title: string; info: { title: string; text: string } }) {
  return (
    <div className="mb-3 flex items-center gap-1.5">
      <h4 className="text-xs font-semibold text-text-primary">{title}</h4>
      <InfoTip {...info} />
    </div>
  );
}

const QUAD = {
  star: {
    label: "Reachable & warm",
    color: "#15803d",
    badge: "bg-emerald-50 text-[#15803d] border-emerald-200",
    recommendation: "Prioritize these calls.",
  },
  warm: {
    label: "Warm, hard to reach",
    color: "#b45309",
    badge: "bg-amber-50 text-[#b45309] border-amber-200",
    recommendation: "Interested but hard to reach. Retry at other times of day.",
  },
  cold: {
    label: "Reachable, cold",
    color: "#1d4ed8",
    badge: "bg-blue-50 text-[#1d4ed8] border-blue-200",
    recommendation: "They answer but rarely convert. Rework the pitch.",
  },
  low: {
    label: "Deprioritize",
    color: "#b91c1c",
    badge: "bg-red-50 text-[#b91c1c] border-red-200",
    recommendation: "Low answer and interest rates.",
  },
};

function quadrant(d: JobTypeStat, avg: { x: number; y: number }) {
  const r = d.answerRate >= avg.x;
  const w = d.interestRate >= avg.y;
  return r && w ? QUAD.star : w ? QUAD.warm : r ? QUAD.cold : QUAD.low;
}

function DetailPanel({
  data,
  avg,
  activeRow,
  isPinned,
  onClearPin,
}: {
  data: JobTypeStat[];
  avg: { x: number; y: number };
  activeRow: JobTypeStat | undefined;
  isPinned: boolean;
  onClearPin: () => void;
}) {
  const summary = useMemo(() => {
    const counts = new Map<OutcomeKey, number>();
    for (const o of OUTCOMES) counts.set(o.key, 0);
    let totalOutcomes = 0;
    for (const row of data) {
      for (const o of OUTCOMES) {
        const c = row.outcomes[o.key] ?? 0;
        if (c > 0) {
          counts.set(o.key, (counts.get(o.key) ?? 0) + c);
          totalOutcomes += c;
        }
      }
    }
    return { counts, totalOutcomes };
  }, [data]);

  if (!activeRow) {
    return (
      <div className="mt-5 min-h-[112px] border-t border-border/60 pt-4">
        <div className="grid grid-cols-1 divide-y divide-border/60 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {(["Positive", "Neutral", "Negative"] as const).map((group) => {
            const groupOutcomes = OUTCOMES.filter((o) => o.group === group);
            const groupCount = groupOutcomes.reduce((s, o) => s + (summary.counts.get(o.key) ?? 0), 0);
            const groupShare = summary.totalOutcomes > 0 ? Math.round((groupCount / summary.totalOutcomes) * 100) : 0;

            return (
              <div
                key={group}
                className="space-y-1.5 py-3 first:pt-0 last:pb-0 sm:px-6 sm:py-0 sm:first:pl-0 sm:last:pr-0"
              >
                <div className="text-xs font-medium tabular-nums text-text-secondary">
                  {group} · {groupShare}%
                </div>
                <div className="space-y-1.5">
                  {groupOutcomes.map((o) => {
                    const count = summary.counts.get(o.key) ?? 0;
                    const sharePct = summary.totalOutcomes > 0 ? Math.round((count / summary.totalOutcomes) * 100) : 0;
                    return (
                      <div
                        key={o.key}
                        className={`flex items-center justify-between gap-2 text-[13px] ${count === 0 ? "opacity-45" : ""}`}
                      >
                        <span className="flex min-w-0 items-center gap-2 text-text-primary">
                          <i className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: o.color }} />
                          <span className="truncate">{o.label}</span>
                        </span>
                        <span className="shrink-0 tabular-nums text-text-secondary">
                          {Math.round(count)} · {sharePct}%
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const q = quadrant(activeRow, avg);
  const jobOutcomeTotal = OUTCOMES.reduce((s, o) => s + (activeRow.outcomes[o.key] ?? 0), 0);
  const jobOutcomes = OUTCOMES.map((o) => {
    const count = activeRow.outcomes[o.key] ?? 0;
    const share = jobOutcomeTotal > 0 ? Math.round((count / jobOutcomeTotal) * 100) : 0;
    return { ...o, count, share };
  })
    .filter((o) => o.count > 0)
    .sort((a, b) => b.count - a.count);

  return (
    <div className="mt-5 min-h-[112px] border-t border-border/60 pt-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <h4 className="text-[13px] font-semibold text-text-primary">{activeRow.name}</h4>
        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${q.badge}`}>
          {q.label}
        </span>
        {isPinned && (
          <button
            type="button"
            onClick={onClearPin}
            aria-label="Clear pinned job type"
            className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-slate-100 hover:text-text-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.75fr)] md:items-start">
        {/* 1. Stat tiles */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-lg bg-[#F8FAFC] dark:bg-muted/40 px-3 py-2">
            <div className="text-[11px] font-medium text-text-secondary">Dialed</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-text-primary">
              {Math.round(activeRow.dialed)}
            </div>
          </div>
          <div className="rounded-lg bg-[#F8FAFC] dark:bg-muted/40 px-3 py-2">
            <div className="text-[11px] font-medium text-text-secondary">Answered %</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-text-primary">
              {pct(activeRow.answerRate)}
            </div>
          </div>
          <div className="rounded-lg bg-[#F8FAFC] dark:bg-muted/40 px-3 py-2">
            <div className="text-[11px] font-medium text-text-secondary">Interested %</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-text-primary">
              {pct(activeRow.interestRate)}
            </div>
          </div>
        </div>

        {/* 2. Outcomes for this job */}
        <div>
          {jobOutcomes.length === 0 ? (
            <span className="text-xs text-text-secondary">No answered call outcomes recorded.</span>
          ) : (
            <div
              className={
                jobOutcomes.length > 4
                  ? "grid grid-cols-1 gap-x-8 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3"
                  : jobOutcomes.length > 2
                  ? "grid grid-cols-1 gap-x-8 gap-y-1.5 sm:grid-cols-2"
                  : "space-y-1.5"
              }
            >
              {jobOutcomes.map((o) => (
                <div key={o.key} className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="flex min-w-0 items-center gap-2 text-text-primary">
                    <i className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: o.color }} />
                    <span className="truncate">{o.label}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-text-secondary">
                    {Math.round(o.count)} · {o.share}%
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Matrix (plain SVG so labels can avoid each other)                   */
/* ------------------------------------------------------------------ */

interface ChartProps {
  data: JobTypeStat[];
  active: string | null;
  pinned: string | null;
  onHover: (n: string | null) => void;
  onToggle: (n: string) => void;
  minSample: number;
}

function Matrix({ data, avg, tall, active, onHover, onToggle, minSample }: ChartProps & { avg: { x: number; y: number }; tall: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [cursor, setCursor] = useState<{ x: number; y: number; answer: number; interest: number } | null>(null);
  const [hoveredBubble, setHoveredBubble] = useState<string | null>(null);
  const height = tall ? 420 : 280;
  const m = { top: 12, right: 12, bottom: 36, left: 50 };
  const iw = Math.max(0, width - m.left - m.right);
  const ih = height - m.top - m.bottom;

  // pad the domain so edge bubbles (0% / 100%) aren't clipped
  const x = (v: number) => m.left + ((v + 7) / 114) * iw;
  const y = (v: number) => m.top + ih - ((v + 7) / 114) * ih;
  const maxDialed = Math.max(...data.map((d) => d.dialed), 1);
  const r = (n: number) => 6 + Math.sqrt(n / maxDialed) * 18;

  // Greedy label placement: biggest bubbles first, try right/left/above/below
  const labels = useMemo(() => {
    if (!width) return new Map<string, { x: number; y: number; anchor: "start" | "end" | "middle" }>();
    const ax = x(avg.x);
    const ay = y(avg.y);
    const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [
      ...data.map((d) => {
        const cx = x(d.answerRate), cy = y(d.interestRate), rr = r(d.dialed);
        return { x0: cx - rr, y0: cy - rr, x1: cx + rr, y1: cy + rr };
      }),
      // Avoid overlapping the vertical & horizontal average split lines (±2px)
      { x0: ax - 2, y0: m.top, x1: ax + 2, y1: m.top + ih },
      { x0: m.left, y0: ay - 2, x1: m.left + iw, y1: ay + 2 },
    ];
    const inBounds = (b: (typeof boxes)[number]) =>
      b.x0 >= m.left && b.x1 <= width - m.right && b.y0 >= m.top && b.y1 <= m.top + ih;
    const overlapsAny = (b: (typeof boxes)[number]) =>
      boxes.some((o) => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0);
    const hit = (b: (typeof boxes)[number]) => !inBounds(b) || overlapsAny(b);

    const out = new Map<string, { x: number; y: number; anchor: "start" | "end" | "middle" }>();
    [...data]
      .sort((a, b) => b.dialed - a.dialed)
      .forEach((d) => {
        const cx = x(d.answerRate), cy = y(d.interestRate), rr = r(d.dialed);
        const tw = d.name.length * 6.4, th = 14, g = 5;
        const tries = [
          // 1–4: right, left, above-center, below-center
          { x: cx + rr + g, y: cy + 4, anchor: "start" as const, box: { x0: cx + rr + g, y0: cy - th / 2, x1: cx + rr + g + tw, y1: cy + th / 2 } },
          { x: cx - rr - g, y: cy + 4, anchor: "end" as const, box: { x0: cx - rr - g - tw, y0: cy - th / 2, x1: cx - rr - g, y1: cy + th / 2 } },
          { x: cx, y: cy - rr - g, anchor: "middle" as const, box: { x0: cx - tw / 2, y0: cy - rr - g - th, x1: cx + tw / 2, y1: cy - rr - g } },
          { x: cx, y: cy + rr + g + 10, anchor: "middle" as const, box: { x0: cx - tw / 2, y0: cy + rr + g, x1: cx + tw / 2, y1: cy + rr + g + th } },
          // 5–8: diagonal / edge-hugging positions (above-left, below-left, above-right, below-right)
          { x: cx + rr, y: cy - rr - g, anchor: "end" as const, box: { x0: cx + rr - tw, y0: cy - rr - g - th, x1: cx + rr, y1: cy - rr - g } },
          { x: cx + rr, y: cy + rr + g + 10, anchor: "end" as const, box: { x0: cx + rr - tw, y0: cy + rr + g, x1: cx + rr, y1: cy + rr + g + th } },
          { x: cx - rr, y: cy - rr - g, anchor: "start" as const, box: { x0: cx - rr, y0: cy - rr - g - th, x1: cx - rr + tw, y1: cy - rr - g } },
          { x: cx - rr, y: cy + rr + g + 10, anchor: "start" as const, box: { x0: cx - rr, y0: cy + rr + g, x1: cx - rr + tw, y1: cy + rr + g + th } },
          // 9–10: further above-left / below-left to clear neighboring bubbles
          { x: cx + rr, y: cy - rr - g - 16, anchor: "end" as const, box: { x0: cx + rr - tw, y0: cy - rr - g - 16 - th, x1: cx + rr, y1: cy - rr - g - 16 } },
          { x: cx + rr, y: cy + rr + g + 26, anchor: "end" as const, box: { x0: cx + rr - tw, y0: cy + rr + g + 16, x1: cx + rr, y1: cy + rr + g + 16 + th } },
        ];
        // Never pick a position that goes outside the plot if an in-bounds candidate exists
        const pick =
          tries.find((t) => !hit(t.box)) ??
          tries.find((t) => inBounds(t.box)) ??
          (cx > m.left + iw / 2 ? tries[1]! : tries[0]!);
        boxes.push(pick.box);
        out.set(d.name, pick);
      });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, width, height, avg]);

  const ticks = [0, 25, 50, 75, 100];

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!iw || !ih) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    if (px < m.left || px > m.left + iw || py < m.top || py > m.top + ih) {
      setCursor(null);
      return;
    }
    const rawAnswer = ((px - m.left) / iw) * 114 - 7;
    const rawInterest = ((m.top + ih - py) / ih) * 114 - 7;
    setCursor({
      x: px,
      y: py,
      answer: Math.max(0, Math.min(100, Math.round(rawAnswer))),
      interest: Math.max(0, Math.min(100, Math.round(rawInterest))),
    });
  };

  const snappedBubble = hoveredBubble ? data.find((d) => d.name === hoveredBubble) : undefined;
  const crosshair = snappedBubble
    ? {
        cx: x(snappedBubble.answerRate),
        cy: y(snappedBubble.interestRate),
        answer: Math.max(0, Math.min(100, Math.round(snappedBubble.answerRate))),
        interest: Math.max(0, Math.min(100, Math.round(snappedBubble.interestRate))),
      }
    : cursor
    ? { cx: cursor.x, cy: cursor.y, answer: cursor.answer, interest: cursor.interest }
    : null;

  return (
    <div>
      {/* Top quadrant labels, outside the plot */}
      <div className="mb-1 flex items-center justify-between pl-[50px] pr-[12px] text-[11px] font-medium">
        <span style={{ color: QUAD.warm.color }}>{QUAD.warm.label}</span>
        <span style={{ color: QUAD.star.color }}>★ {QUAD.star.label}</span>
      </div>

      <div ref={ref} className="relative w-full" style={{ height }}>
        {width > 0 && (
          <svg
            width={width}
            height={height}
            className="overflow-visible"
            onMouseMove={handleSvgMouseMove}
            onMouseLeave={() => {
              setCursor(null);
              setHoveredBubble(null);
            }}
          >
            {/* quadrant tints */}
            <rect x={m.left} y={m.top} width={Math.max(0, x(avg.x) - m.left)} height={Math.max(0, y(avg.y) - m.top)} fill={QUAD.warm.color} opacity={0.07} />
            <rect x={x(avg.x)} y={m.top} width={Math.max(0, m.left + iw - x(avg.x))} height={Math.max(0, y(avg.y) - m.top)} fill={QUAD.star.color} opacity={0.07} />
            <rect x={m.left} y={y(avg.y)} width={Math.max(0, x(avg.x) - m.left)} height={Math.max(0, m.top + ih - y(avg.y))} fill={QUAD.low.color} opacity={0.05} />
            <rect x={x(avg.x)} y={y(avg.y)} width={Math.max(0, m.left + iw - x(avg.x))} height={Math.max(0, m.top + ih - y(avg.y))} fill={QUAD.cold.color} opacity={0.07} />

            {/* grid */}
            {ticks.map((t) => (
              <g key={t}>
                <line x1={m.left} x2={m.left + iw} y1={y(t)} y2={y(t)} stroke="#eef2f6" />
                <text x={m.left - 8} y={y(t) + 3} textAnchor="end" fill="#94A3B8" className="text-[10px]">{t}%</text>
                <text x={x(t)} y={m.top + ih + 16} textAnchor="middle" fill="#94A3B8" className="text-[10px]">{t}%</text>
              </g>
            ))}
            <text x={m.left + iw / 2} y={height - 2} textAnchor="middle" fill="#64748B" className="text-[11px]">Answer rate</text>
            <text transform={`translate(8 ${m.top + ih / 2}) rotate(-90)`} textAnchor="middle" fill="#64748B" className="text-[11px]">Interest rate</text>

            {/* average split lines */}
            <line x1={x(avg.x)} x2={x(avg.x)} y1={m.top} y2={m.top + ih} stroke="#94a3b8" strokeDasharray="3 4" />
            <line x1={m.left} x2={m.left + iw} y1={y(avg.y)} y2={y(avg.y)} stroke="#94a3b8" strokeDasharray="3 4" />

            {/* hover crosshair */}
            {crosshair && (
              <g pointerEvents="none">
                <line
                  x1={crosshair.cx}
                  x2={crosshair.cx}
                  y1={m.top}
                  y2={m.top + ih}
                  stroke="#475569"
                  strokeDasharray="2 3"
                />
                <line
                  x1={m.left}
                  x2={m.left + iw}
                  y1={crosshair.cy}
                  y2={crosshair.cy}
                  stroke="#475569"
                  strokeDasharray="2 3"
                />
                <rect x={crosshair.cx - 16} y={m.top + ih + 4} width={32} height={16} rx={4} fill="#334155" />
                <text x={crosshair.cx} y={m.top + ih + 15} textAnchor="middle" fill="#ffffff" className="text-[10px] font-medium tabular-nums">
                  {crosshair.answer}%
                </text>
                <rect x={m.left - 38} y={crosshair.cy - 8} width={32} height={16} rx={4} fill="#334155" />
                <text x={m.left - 22} y={crosshair.cy + 3} textAnchor="middle" fill="#ffffff" className="text-[10px] font-medium tabular-nums">
                  {crosshair.interest}%
                </text>
              </g>
            )}

            {/* bubbles, biggest first so small ones stay on top */}
            {[...data].sort((a, b) => b.dialed - a.dialed).map((d) => {
              const q = quadrant(d, avg);
              const dim = active && active !== d.name;
              const isActive = active === d.name;
              const low = d.dialed < minSample;
              const l = labels.get(d.name);
              return (
                <g
                  key={d.name}
                  className="cursor-pointer transition-opacity"
                  opacity={dim ? 0.35 : 1}
                  onMouseEnter={() => {
                    setHoveredBubble(d.name);
                    onHover(d.name);
                  }}
                  onMouseLeave={() => {
                    setHoveredBubble(null);
                    onHover(null);
                  }}
                  onClick={() => onToggle(d.name)}
                >
                  <circle
                    cx={x(d.answerRate)}
                    cy={y(d.interestRate)}
                    r={r(d.dialed)}
                    fill={q.color}
                    fillOpacity={isActive ? 0.35 : 0.18}
                    stroke={q.color}
                    strokeWidth={isActive ? 2 : 1.25}
                    strokeDasharray={low ? "3 2" : undefined}
                  />
                  {l && (
                    <text
                      x={l.x}
                      y={l.y}
                      textAnchor={l.anchor}
                      stroke="white"
                      strokeWidth={3}
                      strokeLinejoin="round"
                      paintOrder="stroke"
                      className={`text-[11px] ${isActive ? "font-semibold" : ""}`}
                      fill="#0f172a"
                    >
                      {d.name}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>

      {/* Bottom quadrant labels, outside the plot */}
      <div className="mt-1 flex items-center justify-between pl-[50px] pr-[12px] text-[11px] font-medium">
        <span style={{ color: QUAD.low.color }}>{QUAD.low.label}</span>
        <span style={{ color: QUAD.cold.color }}>{QUAD.cold.label}</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Breakdown (CSS bars — crisp, responsive, no SVG scaling)            */
/* ------------------------------------------------------------------ */

function Breakdown({ data, active, pinned, onHover, onToggle, minSample, stretch }: ChartProps & { stretch?: boolean }) {
  // Same order as the matrix's "goodness": most positive outcomes first
  const rows = useMemo(() => [...data].sort((a, b) => positiveShare(b.outcomes) - positiveShare(a.outcomes)), [data]);

  return (
    <div className={stretch ? "flex flex-1 flex-col" : ""}>
      <ul className={stretch ? "flex flex-1 flex-col justify-between gap-2.5" : "space-y-3"}>
        {rows.map((d) => {
          const dim = active && active !== d.name;
          const isActive = active === d.name;
          const isPinned = pinned === d.name;
          return (
            <li
              key={d.name}
              className={`grid cursor-pointer grid-cols-[minmax(96px,128px)_1fr_24px] items-center gap-3 rounded-md transition-opacity ${dim ? "opacity-[0.35]" : ""}`}
              onMouseEnter={() => onHover(d.name)}
              onMouseLeave={() => onHover(null)}
              onClick={() => onToggle(d.name)}
            >
              <span className={`truncate text-xs ${isActive ? "font-semibold text-text-primary" : "text-text-primary"}`}>
                {d.name}
              </span>

              <div className={`flex h-5 overflow-hidden rounded-md bg-[#F1F5F9] dark:bg-muted ${isPinned ? "ring-2 ring-[#CBD5E1] ring-offset-1" : ""}`}>
                {shares(d.outcomes).map((s, i, arr) => (
                  <div
                    key={s.key}
                    title={`${s.label}: ${pct(s.share)}`}
                    className={`flex items-center justify-center text-[10px] font-semibold ${i < arr.length - 1 ? "border-r border-white" : ""}`}
                    style={{
                      width: `${s.share}%`,
                      background: s.color,
                      color: ["newJob", "other", "otherCoverage", "needsHuman"].includes(s.key) ? "#0f172a" : "#fff",
                    }}
                  >
                    {s.share >= 12 ? pct(s.share) : ""}
                  </div>
                ))}
              </div>

              <span
                className={`text-right text-[11px] tabular-nums ${d.dialed < minSample ? "text-[#D97706]" : "text-text-secondary"}`}
                title={d.dialed < minSample ? "Low sample" : undefined}
              >
                {d.dialed}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
