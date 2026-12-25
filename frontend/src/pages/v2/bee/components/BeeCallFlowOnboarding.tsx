import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Sparkles, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type OnboardingMode = 'closed' | 'welcome' | 'guide';
export type GuideStop = 1 | 2 | 3 | 4 | 5;

export interface BeeCallFlowOnboardingProps {
  mode: OnboardingMode;
  stop: GuideStop;
  hasSteps: boolean;
  openingGoalEmpty: boolean;
  openingScriptEmpty: boolean;
  containerRef: React.RefObject<HTMLElement | null>;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onStartGuide: () => void;
  onDismissWelcome: () => void;
  onStopChange: (stop: GuideStop) => void;
  onSkipGuide: () => void;
  onFinishToStep2: () => void;
  onFillGoalExample: () => void;
  onFillScriptExample: () => void;
  onPickAnswerOption: (answerText: string) => void;
}

const COMMON_ANSWERS = [
  'Says yes or sure',
  'Is busy right now',
  'Is not the account holder',
  'Is not interested',
] as const;

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

function toRelativeRectBox(r: DOMRect, cRect: DOMRect, pad = 6): RectBox {
  const top = Math.max(0, r.top - cRect.top - pad);
  const left = Math.max(0, r.left - cRect.left - pad);
  const right = Math.min(cRect.width, r.right - cRect.left + pad);
  const bottom = Math.min(cRect.height, r.bottom - cRect.top + pad);
  return {
    top,
    left,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number }
): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

function getFocusableElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  const selector =
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0
  );
}

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(val, min), max);
}

function computeCardPosition(
  target: RectBox | null,
  secondary: RectBox | null,
  cardWidth: number,
  cardHeight: number,
  cw: number,
  ch: number,
  isNarrow: boolean
): { top: number; left: number } {
  const EDGE = 12;
  const GAP = 14;

  if (!target || (target.width === 0 && target.height === 0)) {
    return {
      top: clamp((ch - cardHeight) / 2, EDGE, ch - cardHeight - EDGE),
      left: clamp((cw - cardWidth) / 2, EDGE, cw - cardWidth - EDGE),
    };
  }

  const candidates: Array<{ left: number; top: number }> = isNarrow
    ? [
        // Below target
        {
          left: clamp(target.left, EDGE, cw - cardWidth - EDGE),
          top: target.bottom + GAP,
        },
        // Above target
        {
          left: clamp(target.left, EDGE, cw - cardWidth - EDGE),
          top: target.top - cardHeight - GAP,
        },
        // Right of target
        {
          left: target.right + GAP,
          top: clamp(target.top, EDGE, ch - cardHeight - EDGE),
        },
        // Left of target
        {
          left: target.left - cardWidth - GAP,
          top: clamp(target.top, EDGE, ch - cardHeight - EDGE),
        },
      ]
    : [
        // Right of target
        {
          left: target.right + GAP,
          top: clamp(target.top, EDGE, ch - cardHeight - EDGE),
        },
        // Left of target
        {
          left: target.left - cardWidth - GAP,
          top: clamp(target.top, EDGE, ch - cardHeight - EDGE),
        },
        // Below target
        {
          left: clamp(target.left, EDGE, cw - cardWidth - EDGE),
          top: target.bottom + GAP,
        },
        // Above target
        {
          left: clamp(target.left, EDGE, cw - cardWidth - EDGE),
          top: target.top - cardHeight - GAP,
        },
      ];

  for (const pos of candidates) {
    const fitsContainer =
      pos.left >= EDGE &&
      pos.top >= EDGE &&
      pos.left + cardWidth <= cw - EDGE &&
      pos.top + cardHeight <= ch - EDGE;
    if (!fitsContainer) continue;

    const cardBox = {
      left: pos.left,
      top: pos.top,
      right: pos.left + cardWidth,
      bottom: pos.top + cardHeight,
    };

    const hitsTarget = rectsOverlap(cardBox, target);
    const hitsSecondary = secondary ? rectsOverlap(cardBox, secondary) : false;

    if (!hitsTarget && !hitsSecondary) {
      return pos;
    }
  }

  // Fallback: allow overlapping secondary if needed, but never cover primary target if avoidable
  for (const pos of candidates) {
    const clamped = {
      left: clamp(pos.left, EDGE, cw - cardWidth - EDGE),
      top: clamp(pos.top, EDGE, ch - cardHeight - EDGE),
    };
    const cardBox = {
      left: clamped.left,
      top: clamped.top,
      right: clamped.left + cardWidth,
      bottom: clamped.top + cardHeight,
    };
    if (!rectsOverlap(cardBox, target)) {
      return clamped;
    }
  }

  // Last resort for very tall targets: place at bottom-right corner of container
  return {
    left: clamp(cw - cardWidth - EDGE, EDGE, cw - cardWidth - EDGE),
    top: clamp(ch - cardHeight - EDGE, EDGE, ch - cardHeight - EDGE),
  };
}

function buildEvenOddPath(vw: number, vh: number, cutouts: RectBox[]): string {
  const outer = `M 0 0 H ${vw} V ${vh} H 0 Z`;
  const holes = cutouts
    .filter((c) => c.width > 0 && c.height > 0)
    .map((c) => {
      const r = Math.min(12, c.width / 2, c.height / 2);
      const x = c.left;
      const y = c.top;
      const w = c.width;
      const h = c.height;
      return [
        `M ${x + r} ${y}`,
        `H ${x + w - r}`,
        `A ${r} ${r} 0 0 1 ${x + w} ${y + r}`,
        `V ${y + h - r}`,
        `A ${r} ${r} 0 0 1 ${x + w - r} ${y + h}`,
        `H ${x + r}`,
        `A ${r} ${r} 0 0 1 ${x} ${y + h - r}`,
        `V ${y + r}`,
        `A ${r} ${r} 0 0 1 ${x + r} ${y}`,
        'Z',
      ].join(' ');
    })
    .join(' ');
  return `${outer} ${holes}`;
}

export const BeeCallFlowOnboarding: React.FC<BeeCallFlowOnboardingProps> = ({
  mode,
  stop,
  hasSteps,
  openingGoalEmpty,
  openingScriptEmpty,
  containerRef,
  returnFocusRef,
  onStartGuide,
  onDismissWelcome,
  onStopChange,
  onSkipGuide,
  onFinishToStep2,
  onFillGoalExample,
  onFillScriptExample,
  onPickAnswerOption,
}) => {
  const welcomeRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const prevModeRef = useRef<OnboardingMode>('closed');

  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const [secondaryRect, setSecondaryRect] = useState<RectBox | null>(null);
  const [avoidRect, setAvoidRect] = useState<RectBox | null>(null);
  const [bounds, setBounds] = useState<{ cw: number; ch: number; isNarrow: boolean }>({
    cw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    ch: typeof window !== 'undefined' ? window.innerHeight : 800,
    isNarrow: typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  });
  const [cardSize, setCardSize] = useState<{ width: number; height: number }>({
    width: 340,
    height: 240,
  });

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const getTargetElements = useCallback((): {
    primary: HTMLElement | null;
    secondary: HTMLElement | null;
  } => {
    const root = containerRef.current;
    if (!root) return { primary: null, secondary: null };

    switch (stop) {
      case 1:
        return {
          primary: root.querySelector<HTMLElement>('[data-tour="step-goal"]'),
          secondary: null,
        };
      case 2:
        return {
          primary: root.querySelector<HTMLElement>('[data-tour="step-script"]'),
          secondary: root.querySelector<HTMLElement>('[data-tour="preview-step-0"]'),
        };
      case 3:
        return {
          primary: root.querySelector<HTMLElement>('[data-tour="branch-when"]'),
          secondary: null,
        };
      case 4:
        return {
          primary: root.querySelector<HTMLElement>('[data-tour="branch-outcome"]'),
          secondary: null,
        };
      case 5:
        return {
          primary: hasSteps
            ? root.querySelector<HTMLElement>('[data-tour="step-list"]')
            : root.querySelector<HTMLElement>('[data-tour="add-step-row"]'),
          secondary: null,
        };
    }
  }, [containerRef, stop, hasSteps]);

  const measure = useCallback(() => {
    if (mode !== 'guide') return;
    const container = containerRef.current;
    const cRect = container
      ? container.getBoundingClientRect()
      : new DOMRect(0, 0, window.innerWidth, window.innerHeight);

    const cw = container ? container.clientWidth : window.innerWidth;
    const ch = container ? container.clientHeight : window.innerHeight;
    setBounds({ cw: cw > 0 ? cw : window.innerWidth, ch: ch > 0 ? ch : window.innerHeight, isNarrow: window.innerWidth < 1024 });

    const { primary, secondary } = getTargetElements();
    if (primary) {
      setTargetRect(toRelativeRectBox(primary.getBoundingClientRect(), cRect, 6));
      const rowEl = (stop === 3 || stop === 4) ? primary.closest<HTMLElement>('.group') : null;
      setAvoidRect(rowEl ? toRelativeRectBox(rowEl.getBoundingClientRect(), cRect, 6) : null);
    } else {
      setTargetRect(null);
      setAvoidRect(null);
    }

    if (secondary) {
      setSecondaryRect(toRelativeRectBox(secondary.getBoundingClientRect(), cRect, 6));
    } else {
      setSecondaryRect(null);
    }

    if (cardRef.current) {
      const cr = cardRef.current.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0) {
        setCardSize({ width: cr.width, height: cr.height });
      }
    }
  }, [mode, containerRef, getTargetElements]);

  // Scroll target into view when stop or mode changes
  useEffect(() => {
    if (mode !== 'guide') return;
    const { primary } = getTargetElements();
    if (primary && typeof primary.scrollIntoView === 'function') {
      primary.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      });
    }
    measure();
    const raf = requestAnimationFrame(measure);
    const t1 = window.setTimeout(measure, 120);
    const t2 = window.setTimeout(measure, 320);

    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => measure())
        : null;
    if (ro) {
      if (primary) ro.observe(primary);
      if (cardRef.current) ro.observe(cardRef.current);
    }

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      ro?.disconnect();
    };
  }, [mode, stop, getTargetElements, measure, prefersReducedMotion]);

  // Focus management: focus dialog/card on open, return focus on close
  useLayoutEffect(() => {
    const prev = prevModeRef.current;
    prevModeRef.current = mode;

    if (mode === 'welcome' && prev !== 'welcome') {
      const focusables = getFocusableElements(welcomeRef.current);
      (focusables[0] || welcomeRef.current)?.focus();
    } else if (mode === 'guide' && prev !== 'guide') {
      const focusables = getFocusableElements(cardRef.current);
      (focusables[0] || cardRef.current)?.focus();
    } else if (mode === 'closed' && prev !== 'closed') {
      returnFocusRef?.current?.focus();
    }
  }, [mode, returnFocusRef]);

  // Keyboard handling: Escape closes only onboarding; Tab stays within card + highlighted target
  useEffect(() => {
    if (mode === 'closed') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (mode === 'welcome') {
          onDismissWelcome();
        } else {
          onSkipGuide();
        }
        return;
      }

      if (e.key !== 'Tab') return;

      if (mode === 'welcome') {
        const focusables = getFocusableElements(welcomeRef.current);
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;

        if (!welcomeRef.current?.contains(active)) {
          e.preventDefault();
          first.focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      if (mode === 'guide') {
        const cardFocusables = getFocusableElements(cardRef.current);
        const { primary } = getTargetElements();
        const targetFocusables = primary
          ? primary.matches(
              'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
            ? [primary]
            : getFocusableElements(primary)
          : [];
        const allFocusables = [...targetFocusables, ...cardFocusables];
        if (allFocusables.length === 0) return;

        const first = allFocusables[0]!;
        const last = allFocusables[allFocusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;

        if (!allFocusables.includes(active as HTMLElement)) {
          e.preventDefault();
          (cardFocusables[0] || first).focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [mode, onDismissWelcome, onSkipGuide, getTargetElements]);

  if (mode === 'closed') return null;

  const portalTarget = containerRef.current || document.body;

  if (mode === 'welcome') {
    return createPortal(
      <div className="absolute inset-0 z-[60] flex items-center justify-center p-4">
        <div
          className="absolute inset-0 bg-slate-900/50 backdrop-blur-[1px]"
          aria-hidden="true"
          onClick={onDismissWelcome}
        />
        <div
          ref={welcomeRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="bee-onboarding-welcome-title"
          aria-describedby="bee-onboarding-welcome-desc"
          tabIndex={-1}
          className={cn(
            'relative z-10 w-full max-w-[440px] rounded-[18px] border border-[#E2E8F0] bg-white p-6 shadow-2xl outline-none',
            !prefersReducedMotion && 'animate-in fade-in zoom-in-95 duration-150'
          )}
        >
          <div className="flex items-start justify-between gap-3 mb-3">
            <div className="w-9 h-9 rounded-xl bg-[#F1F5F9] text-[#0F172A] flex items-center justify-center shrink-0">
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            </div>
            <button
              type="button"
              onClick={onDismissWelcome}
              aria-label="Close guide"
              className="w-8 h-8 rounded-lg text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 flex items-center justify-center transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <h3
            id="bee-onboarding-welcome-title"
            className="text-[18px] font-extrabold text-[#0F172A] tracking-tight m-0"
          >
            Want help writing your first script?
          </h3>

          <div id="bee-onboarding-welcome-desc" className="mt-2.5 space-y-2 text-[14px] leading-relaxed text-[#475569]">
            <p className="m-0">
              Your steps are ready, and the scripts are empty. We can write the opening together,
              then you do the rest the same way.
            </p>
            <p className="m-0 text-[13px] text-[#64748B]">
              This is optional. &ldquo;Guide me&rdquo; opens it again at any time.
            </p>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onDismissWelcome}
              className="h-9 px-3.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#334155] text-[13px] font-semibold transition-colors"
            >
              I&apos;ll write it myself
            </button>
            <button
              type="button"
              onClick={onStartGuide}
              className="h-9 px-4 rounded-lg bg-[#0c192c] hover:bg-slate-800 text-white text-[13px] font-semibold transition-colors shadow-sm"
            >
              Write it with me
            </button>
          </div>
        </div>
      </div>,
      portalTarget
    );
  }

  // Guide mode (Stops 1 to 5)
  const cutouts = [targetRect, secondaryRect].filter((r): r is RectBox => Boolean(r));
  const maxCardWidth = Math.min(340, Math.max(240, bounds.cw - 24));
  const cardPos = computeCardPosition(
    avoidRect || targetRect,
    secondaryRect,
    Math.min(cardSize.width, maxCardWidth),
    cardSize.height,
    bounds.cw,
    bounds.ch,
    bounds.isNarrow
  );

  const stopMeta: Record<
    GuideStop,
    { title: string; text: string }
  > = {
    1: {
      title: 'Give this step a goal',
      text: 'One sentence about what this part of the call should do. Bee uses it to get back on track.',
    },
    2: {
      title: 'Write what Bee says',
      text: 'Write it the way you would say it, and end with a question.',
    },
    3: {
      title: 'Choose a customer answer',
      text: 'What might they say to that question? Pick a common answer, or type your own.',
    },
    4: {
      title: 'Choose the escalation point',
      text: 'This is what Bee does after that answer: go to a step, handle an objection, or end the call with an action.',
    },
    5: {
      title: 'Do the same for each step',
      text: 'Open the next step to write it, or press "Add step" if your call needs another one.',
    },
  };

  const current = stopMeta[stop];

  return createPortal(
    <>
      {/* Dimmed backdrop with cutout(s) so highlighted targets remain clickable */}
      <svg
        aria-hidden="true"
        className="absolute inset-0 z-40 w-full h-full pointer-events-none"
        viewBox={`0 0 ${bounds.cw} ${bounds.ch}`}
        preserveAspectRatio="none"
      >
        <path
          d={buildEvenOddPath(bounds.cw, bounds.ch, cutouts)}
          fill="rgba(15, 23, 42, 0.48)"
          fillRule="evenodd"
          className="pointer-events-auto"
        />
      </svg>

      {/* Crisp outline around primary target */}
      {targetRect && (
        <div
          aria-hidden="true"
          className={cn(
            'absolute z-40 pointer-events-none rounded-[12px] ring-2 ring-[#3B82F6] shadow-[0_0_0_4px_rgba(59,130,246,0.22)]',
            !prefersReducedMotion && 'transition-all duration-150'
          )}
          style={{
            top: targetRect.top,
            left: targetRect.left,
            width: targetRect.width,
            height: targetRect.height,
          }}
        />
      )}

      {/* Secondary highlight for Opening preview on Stop 2 */}
      {secondaryRect && (
        <div
          aria-hidden="true"
          className={cn(
            'absolute z-40 pointer-events-none rounded-[12px] ring-2 ring-[#3B82F6] shadow-[0_0_0_4px_rgba(59,130,246,0.22)]',
            !prefersReducedMotion && 'transition-all duration-150'
          )}
          style={{
            top: secondaryRect.top,
            left: secondaryRect.left,
            width: secondaryRect.width,
            height: secondaryRect.height,
          }}
        />
      )}

      {/* Floating Guide Card */}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bee-guide-card-title"
        aria-describedby="bee-guide-card-desc"
        tabIndex={-1}
        className={cn(
          'absolute z-[60] rounded-[16px] border border-[#E2E8F0] bg-white p-4 shadow-2xl outline-none flex flex-col gap-3',
          !prefersReducedMotion && 'transition-[top,left] duration-150'
        )}
        style={{
          top: cardPos.top,
          left: cardPos.left,
          width: maxCardWidth,
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569]">
            Stop {stop} of 5
          </span>
          <button
            type="button"
            onClick={onSkipGuide}
            className="text-[12px] font-semibold text-[#64748B] hover:text-[#0F172A] transition-colors"
          >
            Skip the rest
          </button>
        </div>

        <div className="space-y-1.5">
          <h4
            id="bee-guide-card-title"
            className="m-0 text-[15px] font-extrabold text-[#0F172A] leading-snug"
          >
            {current.title}
          </h4>
          <p
            id="bee-guide-card-desc"
            className="m-0 text-[13px] text-[#475569] leading-relaxed"
          >
            {current.text}
          </p>
        </div>

        {/* Stop 1: Fill in an example (only when goal is empty) */}
        {stop === 1 && openingGoalEmpty && (
          <div>
            <button
              type="button"
              onClick={onFillGoalExample}
              className="h-8 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-slate-100 text-[#0F172A] text-[12px] font-semibold transition-colors"
            >
              Fill in an example
            </button>
          </div>
        )}

        {/* Stop 2: Fill in an example (only when script is empty) */}
        {stop === 2 && openingScriptEmpty && (
          <div>
            <button
              type="button"
              onClick={onFillScriptExample}
              className="h-8 px-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-slate-100 text-[#0F172A] text-[12px] font-semibold transition-colors"
            >
              Fill in an example
            </button>
          </div>
        )}

        {/* Stop 3: Common customer answer buttons */}
        {stop === 3 && (
          <div className="flex flex-wrap gap-1.5">
            {COMMON_ANSWERS.map((answer) => (
              <button
                key={answer}
                type="button"
                onClick={() => onPickAnswerOption(answer)}
                className="px-2.5 py-1.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-slate-100 hover:border-[#0F172A] text-[#0F172A] text-[12px] font-semibold transition-colors text-left"
              >
                {answer}
              </button>
            ))}
          </div>
        )}

        {/* Navigation footer */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
          {stop > 1 ? (
            <button
              type="button"
              onClick={() => onStopChange((stop - 1) as GuideStop)}
              className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#334155] text-[12px] font-semibold inline-flex items-center gap-1 transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>
          ) : (
            <span />
          )}

          {stop < 5 ? (
            <button
              type="button"
              onClick={() => onStopChange((stop + 1) as GuideStop)}
              className="h-8 px-3.5 rounded-lg bg-[#0c192c] hover:bg-slate-800 text-white text-[12px] font-semibold inline-flex items-center gap-1 transition-colors shadow-xs"
            >
              <span>Next</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onFinishToStep2}
              className="h-8 px-3.5 rounded-lg bg-[#0c192c] hover:bg-slate-800 text-white text-[12px] font-semibold inline-flex items-center gap-1 transition-colors shadow-xs"
            >
              <span>{hasSteps ? 'Write step 2' : 'Done'}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </>,
    portalTarget
  );
};

export default BeeCallFlowOnboarding;
