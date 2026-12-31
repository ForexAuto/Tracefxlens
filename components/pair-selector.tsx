'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Search, X } from 'lucide-react';
import { AssetCategory, MARKET_PAIRS, MarketPair } from '@/lib/trading-data';

interface PairSelectorProps {
  value: string;
  onChange: (symbol: string) => void;
  disabled?: boolean;
  compact?: boolean;
}

const CATEGORIES: Array<'All' | AssetCategory> = ['All', 'Forex', 'Commodities', 'Crypto', 'Indices'];

export function PairSelector({ value, onChange, disabled, compact = false }: PairSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'All' | AssetCategory>('All');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedPair: MarketPair = useMemo(
    () => MARKET_PAIRS.find((pair) => pair.symbol === value) || MARKET_PAIRS[0],
    [value]
  );

  const filteredPairs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return MARKET_PAIRS.filter((pair) => {
      if (activeCategory !== 'All' && pair.category !== activeCategory) return false;
      if (!q) return true;
      return (
        pair.symbol.toLowerCase().includes(q) ||
        pair.symbol.replace(/\//g, '').toLowerCase().includes(q) ||
        pair.name.toLowerCase().includes(q)
      );
    });
  }, [query, activeCategory]);

  const closeMenu = () => {
    setOpen(false);
    setQuery('');
  };

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 80);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.clearTimeout(timer);
    };
  }, [open]);

  const handleSelect = (symbol: string) => {
    onChange(symbol);
    closeMenu();
    triggerRef.current?.focus();
  };

  return (
    <div className="relative min-w-0">
      {!compact && <label className="mb-1.5 block text-xs font-medium text-slate-400">Market Pair</label>}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={compact
          ? "inline-flex min-h-7 max-w-full items-center gap-1 rounded-md text-left font-[family-name:var(--font-mono)] text-sm font-semibold tracking-tight text-slate-100 hover:text-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-60"
          : "flex min-h-[50px] w-full items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0D1320] px-3 py-2 text-left transition-colors duration-150 hover:border-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-60"}
      >
        {compact ? (
          <>
            <span className="truncate">{selectedPair.symbol.replace(/\//g, '')}</span>
            <span aria-hidden="true" className={`text-xs text-slate-400 transition-transform ${open ? 'rotate-180 text-sky-400' : ''}`}>⌄</span>
          </>
        ) : (
          <>
            <div className="min-w-0">
              <div className="font-[family-name:var(--font-mono)] text-sm font-semibold tracking-tight text-slate-100 whitespace-nowrap truncate">{selectedPair.symbol}</div>
              <p className="truncate text-[11px] text-slate-400">{selectedPair.category} · {selectedPair.name}</p>
            </div>
            <span aria-hidden="true" className={`text-xs text-slate-400 transition-transform ${open ? 'rotate-180 text-sky-400' : ''}`}>⌄</span>
          </>
        )}
      </button>

      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              key="pair-selector-modal"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="fixed inset-0 z-[130] flex items-center justify-center bg-[#04070E]/75 p-4 backdrop-blur-sm"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  closeMenu();
                  triggerRef.current?.focus();
                }
              }}
            >
              <motion.section
                role="dialog"
                aria-modal="true"
                aria-labelledby="pair-selector-modal-title"
                initial={{ opacity: 0, y: 10, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.985 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="flex max-h-[min(75dvh,680px)] w-full max-w-md flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-[#0D1320] text-slate-100 shadow-2xl"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
                  <h2 id="pair-selector-modal-title" className="font-[family-name:var(--font-display)] text-base font-semibold tracking-tight text-white">
                    Select Market Pair
                  </h2>
                  <button
                    type="button"
                    onClick={() => { closeMenu(); triggerRef.current?.focus(); }}
                    aria-label="Close market pair selector"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="max-h-[75dvh] space-y-4 overflow-y-auto px-5 py-5">
                  <section className="space-y-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Find Instrument</p>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Search pair or instrument..."
                        className="min-h-[44px] w-full rounded-lg border border-slate-800 bg-[#090D16] pl-10 pr-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition-colors focus:border-sky-500"
                      />
                    </div>
                  </section>

                  <section className="space-y-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Instrument Class</p>
                    <div className="flex flex-wrap gap-1.5 rounded-lg bg-[#090D16] p-1">
                      {CATEGORIES.map((category) => {
                        const active = activeCategory === category;
                        return (
                          <button
                            key={category}
                            type="button"
                            onClick={() => setActiveCategory(category)}
                            aria-pressed={active}
                            className={`min-h-[34px] rounded-md px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${active ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:bg-slate-800/80 hover:text-slate-100'}`}
                          >
                            {category}
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Supported Instruments</p>
                      <span className="text-[11px] tabular-nums text-slate-500">{filteredPairs.length} of {MARKET_PAIRS.length}</span>
                    </div>
                    <div className="space-y-1 rounded-lg bg-[#090D16] p-1.5">
                      {filteredPairs.map((pair) => {
                        const selected = pair.symbol === value;
                        return (
                          <button
                            key={pair.symbol}
                            type="button"
                            onClick={() => handleSelect(pair.symbol)}
                            aria-pressed={selected}
                            className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${selected ? 'bg-sky-500/15 text-sky-100' : 'text-slate-200 hover:bg-slate-800/80'}`}
                          >
                            <span className="min-w-0">
                              <span className="flex items-center gap-2">
                                <span className="font-[family-name:var(--font-mono)] text-sm font-semibold tabular-nums">{pair.symbol.replace(/\//g, '')}</span>
                                <span className="text-[10px] uppercase tracking-wide text-slate-500">{pair.category}</span>
                              </span>
                              <span className="block truncate text-xs text-slate-500">{pair.name}</span>
                            </span>
                            {selected && <Check className="h-4 w-4 shrink-0 text-sky-400" />}
                          </button>
                        );
                      })}
                      {filteredPairs.length === 0 && (
                        <p className="px-3 py-8 text-center text-sm text-slate-500">No supported instruments match that search.</p>
                      )}
                    </div>
                  </section>
                </div>
              </motion.section>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  );
}
