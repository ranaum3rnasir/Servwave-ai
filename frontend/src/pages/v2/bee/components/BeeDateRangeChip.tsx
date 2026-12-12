import React, { useState } from 'react';
import { Calendar, ChevronDown } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function formatBeeDateRangeLabel(range: string): string {
  if (range === 'today') return 'today';
  if (range === 'yesterday') return 'yesterday';
  if (range === '7d') return 'last 7 days';
  if (range === '30d') return 'last 30 days';
  if (range === '60d') return 'last 60 days';
  if (range === '90d') return 'last 90 days';
  if (range.startsWith('custom:')) {
    const [, start, end] = range.split(':');
    if (start && end) return `${start} – ${end}`;
    return 'custom range';
  }
  const m = /^(\d+)d$/i.exec(range);
  if (m) return `last ${m[1]} days`;
  return 'last 7 days';
}

interface BeeDateRangeChipProps {
  value: string;
  onChange: (nextRange: string) => void;
  className?: string;
  children?: React.ReactNode;
}

const PRESETS = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '60d', label: 'Last 60 days' },
  { value: '90d', label: 'Last 90 days' },
] as const;

export const BeeDateRangeChip: React.FC<BeeDateRangeChipProps> = ({
  value,
  onChange,
  className,
  children,
}) => {
  const [open, setOpen] = useState(false);
  const [showCustom, setShowCustom] = useState(value.startsWith('custom:'));
  const [startDate, setStartDate] = useState(() => {
    if (value.startsWith('custom:')) return value.split(':')[1] || '';
    const d = new Date(Date.now() - 29 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const [endDate, setEndDate] = useState(() => {
    if (value.startsWith('custom:')) return value.split(':')[2] || '';
    return new Date().toISOString().slice(0, 10);
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {children ?? (
          <button
            type="button"
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-slate-100 transition-colors cursor-pointer',
              className
            )}
            title="Change time range"
          >
            <span>{formatBeeDateRangeLabel(value)}</span>
            <ChevronDown className="h-3 w-3 opacity-70" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-2 space-y-1">
        {PRESETS.map((p) => {
          const active = value === p.value;
          return (
            <button
              key={p.value}
              type="button"
              onClick={() => {
                setShowCustom(false);
                onChange(p.value);
                setOpen(false);
              }}
              className={cn(
                'w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors',
                active
                  ? 'bg-[#0F3D3E] text-white'
                  : 'text-text-primary hover:bg-slate-100'
              )}
            >
              {p.label}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setShowCustom((prev) => !prev)}
          className={cn(
            'w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center justify-between transition-colors',
            value.startsWith('custom:') || showCustom
              ? 'bg-slate-100 text-text-primary font-semibold'
              : 'text-text-primary hover:bg-slate-100'
          )}
        >
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 text-text-secondary" />
            Custom range
          </span>
        </button>

        {showCustom && (
          <div className="pt-2 mt-1 border-t border-border space-y-2 px-1">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-text-secondary block">
                From
                <input
                  type="date"
                  value={startDate}
                  max={endDate || undefined}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-0.5 w-full rounded-md border border-border bg-white px-2 py-1 text-xs text-text-primary"
                />
              </label>
              <label className="text-[11px] font-medium text-text-secondary block">
                To
                <input
                  type="date"
                  value={endDate}
                  min={startDate || undefined}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="mt-0.5 w-full rounded-md border border-border bg-white px-2 py-1 text-xs text-text-primary"
                />
              </label>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={!startDate || !endDate || startDate > endDate}
              onClick={() => {
                onChange(`custom:${startDate}:${endDate}`);
                setOpen(false);
              }}
              className="w-full h-7 text-xs bg-[#0F3D3E] hover:bg-[#0F766E] text-white"
            >
              Apply
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};
