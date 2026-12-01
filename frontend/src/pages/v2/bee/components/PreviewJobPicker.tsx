import React, { useState, useEffect, useRef, useMemo, useId } from 'react';
import { Search, X, Check, Loader2 } from 'lucide-react';
import { beeApi } from '@/lib/api/bee';
import {
  PreviewJob,
  PreviewJobGroup,
  PreviewJobTypeMeta,
  buildDefaultPreviewGroups,
  formatShortServiceDate,
  getCustomerInitials,
  normalizePreviewSearchQuery,
  searchPreviewGroups,
} from '@/lib/bee/previewJobPicker';
import { cn } from '@/lib/utils';

interface PreviewJobPickerProps {
  jobTypes: PreviewJobTypeMeta[];
  defaultRealJobs: PreviewJob[];
  selectedJob: PreviewJob | null;
  onSelect: (job: PreviewJob) => void;
  isLoadingInitial?: boolean;
  /** When false, only real company jobs are shown (e.g. for live Test Call context). Defaults to true. */
  includeSamples?: boolean;
}

/** Formats job number without duplicating `#` when displayed as `#jobNumber`. */
function stripLeadingHash(jobNumber: string): string {
  return (jobNumber || '').replace(/^#+/, '');
}

/** Highlights any case-insensitive occurrence of `query` inside `text`. */
function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = normalizePreviewSearchQuery(query);
  if (!needle) return <>{text}</>;

  const lowerText = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let idx = lowerText.indexOf(needle, cursor);
  let key = 0;

  while (idx !== -1) {
    if (idx > cursor) {
      parts.push(<React.Fragment key={key++}>{text.slice(cursor, idx)}</React.Fragment>);
    }
    parts.push(
      <mark
        key={key++}
        className="bg-[#FEF08A] text-[#0F172A] rounded-[2px] px-0.5 font-semibold"
      >
        {text.slice(idx, idx + needle.length)}
      </mark>
    );
    cursor = idx + needle.length;
    idx = lowerText.indexOf(needle, cursor);
  }

  if (cursor < text.length) {
    parts.push(<React.Fragment key={key++}>{text.slice(cursor)}</React.Fragment>);
  }

  return <>{parts}</>;
}

export const PreviewJobPicker: React.FC<PreviewJobPickerProps> = ({
  jobTypes,
  defaultRealJobs,
  selectedJob,
  onSelect,
  isLoadingInitial = false,
  includeSamples = true,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<PreviewJob[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = useId();

  const isTyping = query.trim().length > 0;
  const isSearchMode = debouncedQuery.trim().length > 0;

  // 250ms debounce before hitting backend search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  // Fetch matching real jobs from backend when debouncedQuery is non-empty
  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);

    beeApi
      .searchPreviewJobs({ q: trimmed, limit: 20 })
      .then((res) => {
        if (!cancelled) {
          setSearchResults(res.jobs || []);
        }
      })
      .catch(async () => {
        // Fallback to /sample-jobs search if /jobs/search is not yet mounted on a running server
        try {
          const fallback = await beeApi.getSampleJobs({ search: trimmed, limit: 20 });
          if (!cancelled) {
            setSearchResults(
              (fallback.jobs || []).map((j) => ({
                id: j.id,
                jobNumber: j.job_number,
                customerName: j.customer_name || 'Customer',
                jobType: j.job_type || 'General Service',
                jobTypeId: j.job_type || 'General Service',
                address: j.service_address || '',
                serviceDate: j.warranty_end_date || new Date().toISOString(),
                isSample: false,
                customerPhone: j.customer_phone,
              }))
            );
          }
        } catch {
          if (!cancelled) {
            setSearchResults([]);
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsSearching(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery]);

  // Close on click outside
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [open]);

  const groups: PreviewJobGroup[] = useMemo(() => {
    const rawGroups = isSearchMode
      ? searchPreviewGroups(jobTypes, searchResults, debouncedQuery)
      : buildDefaultPreviewGroups(jobTypes, defaultRealJobs);

    if (includeSamples) return rawGroups;

    return rawGroups
      .map((g) => ({
        ...g,
        jobs: g.jobs.filter((j) => !j.isSample),
      }))
      .filter((g) => g.jobs.length > 0);
  }, [isSearchMode, jobTypes, searchResults, debouncedQuery, defaultRealJobs, includeSamples]);

  const flatJobs = useMemo(() => groups.flatMap((g) => g.jobs), [groups]);

  // Reset active keyboard index when groups change
  useEffect(() => {
    if (!open) {
      setActiveIndex(-1);
      return;
    }
    if (flatJobs.length === 0) {
      setActiveIndex(-1);
    } else if (activeIndex >= flatJobs.length) {
      setActiveIndex(0);
    }
  }, [open, flatJobs.length, activeIndex]);

  // Scroll highlighted option into view during keyboard navigation
  useEffect(() => {
    if (activeIndex >= 0 && optionRefs.current[activeIndex]) {
      optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  const handlePick = (job: PreviewJob) => {
    onSelect(job);
    setOpen(false);
    setQuery('');
    setDebouncedQuery('');
    setActiveIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActiveIndex(flatJobs.length > 0 ? 0 : -1);
        return;
      }
      if (flatJobs.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatJobs.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActiveIndex(flatJobs.length > 0 ? flatJobs.length - 1 : -1);
        return;
      }
      if (flatJobs.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? flatJobs.length - 1 : prev - 1));
      }
    } else if (e.key === 'Enter') {
      if (open && activeIndex >= 0 && flatJobs[activeIndex]) {
        e.preventDefault();
        handlePick(flatJobs[activeIndex]!);
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        setOpen(false);
      }
    }
  };

  const totalResultsCount = flatJobs.length;
  const activeDescendantId =
    open && activeIndex >= 0 && flatJobs[activeIndex]
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  let runningOptionIdx = -1;

  return (
    <div ref={containerRef} className="flex flex-col gap-2.5 relative">
      {/* Pill-shaped search input */}
      <div className="relative">
        <Search
          className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
          aria-autocomplete="list"
          value={query}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Search job type, job #, or customer"
          className={cn(
            'w-full h-10 rounded-full bg-white border text-[13px] text-[#0F172A] placeholder:text-slate-400 pl-9 focus:outline-none transition-all',
            isTyping ? 'pr-24' : 'pr-4',
            open
              ? 'border-[#0F172A] ring-2 ring-[#0F172A]/10'
              : 'border-[#CBD5E1] hover:border-slate-400'
          )}
        />

        {isTyping && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
            {isSearching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
            ) : (
              <span className="text-[11px] font-medium text-slate-400 tabular-nums">
                {totalResultsCount} {totalResultsCount === 1 ? 'result' : 'results'}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setDebouncedQuery('');
                setSearchResults([]);
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="p-0.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Dropdown Listbox */}
      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Preview jobs"
          className="absolute left-0 right-0 top-[44px] z-40 rounded-2xl border border-[#E2E8F0] bg-white shadow-lg overflow-hidden"
        >
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
            {isLoadingInitial && !isSearchMode && defaultRealJobs.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading jobs...
              </div>
            ) : groups.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                No jobs match. Try a job type, job number, or customer name.
              </div>
            ) : (
              groups.map((group) => {
                const rightHeaderLabel = isSearchMode
                  ? `${group.jobs.length} ${group.jobs.length === 1 ? 'match' : 'matches'}`
                  : group.totalRealJobs > 0
                  ? `${group.totalRealJobs} ${group.totalRealJobs === 1 ? 'job' : 'jobs'}`
                  : 'No jobs yet';

                return (
                  <div
                    key={group.jobTypeId}
                    role="group"
                    aria-label={group.jobType}
                    className="py-1.5"
                  >
                    <div className="flex items-center justify-between px-3.5 py-1.5">
                      <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500">
                        {group.jobType}
                      </span>
                      <span className="text-[11px] font-medium text-slate-400">
                        {rightHeaderLabel}
                      </span>
                    </div>

                    <div className="space-y-0.5">
                      {group.jobs.map((job) => {
                        runningOptionIdx += 1;
                        const optIdx = runningOptionIdx;
                        const isSelected = selectedJob?.id === job.id;
                        const isActive = activeIndex === optIdx;
                        const cleanNum = stripLeadingHash(job.jobNumber);
                        const dateLabel = formatShortServiceDate(job.serviceDate);

                        return (
                          <button
                            key={job.id}
                            id={`${listboxId}-opt-${optIdx}`}
                            ref={(el) => {
                              optionRefs.current[optIdx] = el;
                            }}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onMouseEnter={() => setActiveIndex(optIdx)}
                            onClick={() => handlePick(job)}
                            className={cn(
                              'w-full px-3.5 py-2 flex items-center justify-between gap-2.5 text-left transition-colors',
                              isSelected
                                ? 'bg-slate-100'
                                : isActive
                                ? 'bg-slate-50'
                                : 'hover:bg-slate-50'
                            )}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={cn(
                                  'h-7 w-7 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0',
                                  job.isSample
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-slate-200 text-slate-700'
                                )}
                              >
                                {getCustomerInitials(job.customerName)}
                              </span>
                              <span className="text-[13px] text-[#0F172A] truncate">
                                <span className="font-medium">
                                  <HighlightedText
                                    text={job.customerName}
                                    query={isSearchMode ? debouncedQuery : ''}
                                  />
                                </span>
                                <span className="text-slate-400 mx-1.5">·</span>
                                <span className="text-slate-600 font-medium">
                                  #
                                  <HighlightedText
                                    text={cleanNum}
                                    query={isSearchMode ? debouncedQuery : ''}
                                  />
                                </span>
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {job.isSample ? (
                                <span className="inline-flex items-center rounded-full bg-[#FEF3C7] border border-[#FDE68A] px-2.5 py-0.5 text-[11px] font-semibold text-[#92400E]">
                                  Sample data
                                </span>
                              ) : (
                                dateLabel && (
                                  <span className="text-[12px] text-slate-400 tabular-nums">
                                    {dateLabel}
                                  </span>
                                )
                              )}
                              {isSelected && (
                                <Check className="h-3.5 w-3.5 text-[#0F172A]" aria-hidden="true" />
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer hint */}
          <div className="flex items-center justify-between px-3.5 py-2 bg-slate-50 border-t border-slate-100 text-[11px] text-slate-400">
            <span>↑ ↓ to move · Enter to pick</span>
            <span>
              {groups.length} {groups.length === 1 ? 'job type' : 'job types'}
            </span>
          </div>
        </div>
      )}

      {/* Selected job dark pill */}
      {selectedJob && (
        <div className="flex flex-wrap items-center">
          <div className="inline-flex items-center gap-2 h-[34px] px-3.5 rounded-full bg-[#0F172A] text-white text-[13px] font-semibold shadow-xs">
            <span>
              {selectedJob.customerName} · #{stripLeadingHash(selectedJob.jobNumber)}
            </span>
            {selectedJob.isSample && (
              <span className="inline-flex items-center rounded-full bg-[#FBBF24] text-[#0F172A] px-2 py-0.5 text-[11px] font-bold leading-none">
                Sample data
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
