import React, { useEffect, useRef, useState } from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { Info } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

export interface InfoTipProps {
  title: string;
  text: string;
  ariaLabel?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children?: React.ReactNode;
}

export const InfoTip: React.FC<InfoTipProps> = ({ title, text, ariaLabel, side = 'top', children }) => {
  const [hoverOpen, setHoverOpen] = useState(false);
  const [tapOpen, setTapOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const isOpen = hoverOpen || tapOpen;

  useEffect(() => {
    if (!tapOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
        setTapOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTapOpen(false);
        setHoverOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [tapOpen]);

  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip
        open={isOpen}
        onOpenChange={(next) => {
          setHoverOpen(next);
          if (!next) setTapOpen(false);
        }}
      >
        <TooltipTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            aria-label={ariaLabel ?? `About ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              setTapOpen((prev) => !prev);
            }}
            className="inline-flex items-center justify-center rounded-full text-text-secondary hover:text-text-primary focus-visible:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors cursor-pointer shrink-0"
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent
          side={side}
          collisionPadding={8}
          className="max-w-[260px] rounded-md border border-border bg-surface-light px-3 py-2 text-xs leading-relaxed text-text-primary shadow-md"
        >
          <p>{text}</p>
          {children}
          <TooltipPrimitive.Arrow className="fill-slate-300 dark:fill-slate-600" width={10} height={5} />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};
