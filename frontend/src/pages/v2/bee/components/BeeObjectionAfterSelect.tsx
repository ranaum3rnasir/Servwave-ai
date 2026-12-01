import React, { useState, useRef, useEffect } from 'react';
import { Outcome, RETURN, Step } from '@/lib/bee/agentFlow';
import { cn } from '@/lib/utils';
import { ChevronDown } from 'lucide-react';

export interface BeeObjectionAfterSelectProps {
  after: Outcome;
  allSteps: Step[];
  onChange: (after: Outcome) => void;
}

export const BeeObjectionAfterSelect: React.FC<BeeObjectionAfterSelectProps> = ({
  after,
  allSteps,
  onChange,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const getLabel = (outcome: Outcome): string => {
    switch (outcome.type) {
      case 'goto': {
        if (outcome.stepId === RETURN) return 'Back to current step';
        const target = allSteps.find((s) => s.id === outcome.stepId);
        return `Go to: ${target ? target.title : outcome.stepId}`;
      }
      case 'callback':
        return 'Book a callback, end call';
      case 'transfer':
        return 'Note for team follow-up, end call';
      case 'do_not_call':
        return 'Add to Do Not Call, end call';
      case 'end_call':
        return 'End call';
      default:
        return outcome.type;
    }
  };

  const selectOutcome = (outcome: Outcome) => {
    onChange(outcome);
    setMenuOpen(false);
  };

  const isSelected = (candidate: Outcome): boolean => {
    if (candidate.type !== after.type) return false;
    if (candidate.type === 'goto' && after.type === 'goto') {
      return candidate.stepId === after.stepId;
    }
    return true;
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-expanded={menuOpen}
        className={cn(
          'inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#334155] bg-[#F1F5F9] hover:bg-[#E2E8F0] border border-[#E2E8F0] rounded-full px-2.5 py-1 transition-colors cursor-pointer'
        )}
        title="Change what happens after this objection"
      >
        <span>Then: {getLabel(after)}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-70 shrink-0" />
      </button>

      {menuOpen && (
        <div
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-72 max-h-72 bg-white border border-[#E2E8F0] rounded-[14px] shadow-xl overflow-y-auto p-1 divide-y divide-slate-100 animate-in fade-in zoom-in-95 duration-100"
          style={{ boxShadow: '0 12px 32px rgba(15,23,42,.15)' }}
        >
          <div className="py-1">
            <div className="px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
              After Objection
            </div>
            <button
              type="button"
              onClick={() => selectOutcome({ type: 'goto', stepId: RETURN })}
              className={cn(
                'w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors',
                isSelected({ type: 'goto', stepId: RETURN })
                  ? 'bg-[#EFF6FF] text-[#1E3A8A] font-semibold'
                  : 'text-slate-700 hover:bg-slate-100'
              )}
            >
              Back to current step
            </button>
            {allSteps.map((s, idx) => {
              const candidate: Outcome = { type: 'goto', stepId: s.id };
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => selectOutcome(candidate)}
                  className={cn(
                    'w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors truncate',
                    isSelected(candidate)
                      ? 'bg-[#EFF6FF] text-[#1E3A8A] font-semibold'
                      : 'text-slate-700 hover:bg-slate-100'
                  )}
                >
                  Go to: {idx + 1}. {s.title}
                </button>
              );
            })}
          </div>

          <div className="py-1">
            <div className="px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
              Call Actions
            </div>
            <button
              type="button"
              onClick={() => selectOutcome({ type: 'callback' })}
              className={cn(
                'w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors',
                isSelected({ type: 'callback' })
                  ? 'bg-slate-100 text-[#0F172A] font-semibold'
                  : 'text-slate-700 hover:bg-slate-100'
              )}
            >
              Book a callback, end call
            </button>
            <button
              type="button"
              onClick={() => selectOutcome({ type: 'do_not_call' })}
              className={cn(
                'w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors',
                isSelected({ type: 'do_not_call' })
                  ? 'bg-[#FEF2F2] text-[#991B1B] font-semibold'
                  : 'text-rose-700 hover:bg-rose-50'
              )}
            >
              Add to Do Not Call, end call
            </button>
            <button
              type="button"
              onClick={() => selectOutcome({ type: 'end_call' })}
              className={cn(
                'w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors',
                isSelected({ type: 'end_call' })
                  ? 'bg-slate-100 text-[#0F172A] font-semibold'
                  : 'text-slate-700 hover:bg-slate-100'
              )}
            >
              End call
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default BeeObjectionAfterSelect;
