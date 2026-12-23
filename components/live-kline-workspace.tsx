'use client';
import React,{useEffect,useMemo,useState} from 'react';
import dynamic from 'next/dynamic';
import {CandlestickChart,Info,Activity} from 'lucide-react';
import {analyzeMarketStructure,formatStructurePrice,type MarketCandle} from '@/lib/live-market-structure';
import {AppHeaderWithSidebar} from '@/components/navigation-sidebar';
const LiveKlineChart=dynamic(()=>import('@/components/live-kline-chart').then(m=>m.LiveKlineChart),{ssr:false,loading:()=> <div className="h-[min(66vh,620px)] min-h-[390px] animate-pulse rounded-xl border border-slate-800 bg-[#0B111D]"/>});
import {MARKET_PAIRS} from '@/lib/trading-data';
import {loadLiveChartBars,saveLiveChartBars} from '@/lib/workspace-storage';
const TFS=['M1','M5','M15','M30','H1','H4','D1'];
const LIVE_CHART_PREFS_KEY='tracefx-live-chart-selection-v1';
export function LiveKlineWorkspace(){
 const [pair,setPair]=useState('XAU/USD');const [tf,setTf]=useState('H1');const [preferencesLoaded,setPreferencesLoaded]=useState(false);const [marketBars,setMarketBars]=useState<MarketCandle[]>([]);const [cachedBarsLoaded,setCachedBarsLoaded]=useState(false);
 useEffect(()=>{
  try{
   const raw=localStorage.getItem(LIVE_CHART_PREFS_KEY);
   if(raw){const saved=JSON.parse(raw) as {pair?:unknown;timeframe?:unknown};
    if(typeof saved.pair==='string'&&MARKET_PAIRS.some(item=>item.symbol===saved.pair))setPair(saved.pair);
    if(typeof saved.timeframe==='string'&&TFS.includes(saved.timeframe))setTf(saved.timeframe);
   }
  }catch{/* Ignore unavailable or malformed local preferences. */}
  setPreferencesLoaded(true);
 },[]);
 useEffect(()=>{
  if(!preferencesLoaded)return;
  try{localStorage.setItem(LIVE_CHART_PREFS_KEY,JSON.stringify({pair,timeframe:tf}));}catch{/* Storage may be unavailable; chart remains usable. */}
 },[pair,tf,preferencesLoaded]);
 useEffect(()=>{if(!preferencesLoaded)return;let active=true;setCachedBarsLoaded(false);void loadLiveChartBars(pair,tf).then(record=>{if(active&&record)setMarketBars(record.bars);}).finally(()=>{if(active)setCachedBarsLoaded(true);});return()=>{active=false;};},[pair,tf,preferencesLoaded]);
 useEffect(()=>{if(!preferencesLoaded||!cachedBarsLoaded||marketBars.length<12)return;const timer=window.setTimeout(()=>{void saveLiveChartBars(pair,tf,marketBars.map(c=>({...c,volume:c.volume??0})));},500);return()=>window.clearTimeout(timer);},[pair,tf,marketBars,preferencesLoaded,cachedBarsLoaded]);
 const info=useMemo(()=>MARKET_PAIRS.find(x=>x.symbol===pair),[pair]);const precision=info?.decimals??(pair.includes('JPY')?3:5);const structure=useMemo(()=>analyzeMarketStructure(marketBars),[marketBars]);
 return <div className="min-h-screen bg-[#090D16]"><AppHeaderWithSidebar activeRoute="live-chart"/><main className="mx-auto w-full max-w-[1600px] space-y-4 px-3 py-4 sm:px-5 sm:py-6">
  <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="mb-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-[.16em] text-sky-400"><CandlestickChart className="h-3.5 w-3.5"/>Live market workspace</div><h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">Live Chart Analysis</h1></div></div>
  {preferencesLoaded&&cachedBarsLoaded?<LiveKlineChart key={pair+':'+tf} symbol={pair} timeframe={tf} precision={precision} structure={structure} initialBars={marketBars} onPairChange={(next)=>{setMarketBars([]);setPair(next);}} onTimeframeChange={(next)=>{setMarketBars([]);setTf(next);}} onBarsChange={setMarketBars}/>:<div className="h-[min(66vh,620px)] min-h-[390px] animate-pulse rounded-xl border border-slate-800 bg-[#0B111D]"/>}
  <section className="rounded-xl border border-slate-800/70 bg-[#0D1320]/70 p-3 sm:p-4">
   <div className="mb-3 flex items-center justify-between gap-2"><div className="flex items-center gap-2"><Activity className="h-4 w-4 text-sky-400"/><h2 className="text-sm font-semibold text-slate-100">Market Structure</h2></div><span className="text-[10px] text-slate-500">OHLC-derived · ${tf}</span></div>
   {!structure?<p className="text-xs text-slate-500">Waiting for enough historical candles to confirm market structure…</p>:<>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
     <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Directional bias</p><p className={`mt-1 text-base font-semibold ${structure.bias==='Bullish'?'text-emerald-400':structure.bias==='Bearish'?'text-rose-400':'text-slate-200'}`}>{structure.bias}</p></div>
     <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Latest close</p><p className="mt-1 font-mono text-sm text-slate-100">{formatStructurePrice(structure.lastPrice,precision)}</p></div>
     <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Swing high</p><p className="mt-1 font-mono text-sm text-slate-100">{structure.swingHigh===null?'—':formatStructurePrice(structure.swingHigh,precision)}</p></div>
     <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Swing low</p><p className="mt-1 font-mono text-sm text-slate-100">{structure.swingLow===null?'—':formatStructurePrice(structure.swingLow,precision)}</p></div>
    </div>
    <div className="mt-3 flex items-center justify-between text-[10px] text-slate-500"><span>{Math.min(structure.candleCount,200)}-candle structure window</span><span>{structure.findings.length} findings</span></div>
    {structure.findings.length>0?<div className="mt-2 divide-y divide-slate-800/70">{structure.findings.map((finding,index)=><div key={finding.kind+String(finding.timestamp)+index} className="flex items-start justify-between gap-3 py-2"><div className="min-w-0"><p className="text-xs font-medium text-slate-200">{finding.kind}</p><p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">{finding.detail}</p></div><div className="shrink-0 text-right"><p className={`text-[10px] font-semibold ${finding.direction==='Bullish'?'text-emerald-400':finding.direction==='Bearish'?'text-rose-400':'text-slate-400'}`}>{finding.direction}</p>{finding.price!==undefined&&<p className="mt-0.5 font-mono text-[10px] text-slate-400">{formatStructurePrice(finding.price,precision)}</p>}</div></div>)}</div>:<p className="mt-3 text-xs text-slate-500">No recent structure breaks, sweeps, imbalances or equal-level clusters detected.</p>}
   </>}
   <p className="mt-3 text-[10px] leading-relaxed text-slate-600">Swing points require two candles of confirmation on each side. FVGs are graded against formation-time ATR and displacement; the engine tracks touch, partial fill, full fill and close-through inversion. IFVG and overlapping BPR zones are detected as rule-based candidates, not trade signals.</p>
  </section>
  <div className="flex items-start gap-2 rounded-xl border border-slate-800/70 bg-[#0D1320]/70 px-3 py-3 text-xs leading-relaxed text-slate-400"><Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400"/><p>The chart currently uses BiQuote's broker-aggregated mid-price feed. Historical candles are limited to the provider's rolling window. Model analysis, structured ICT annotations and Analyze-style signal results will be connected after the live chart and data feed are validated.</p></div>
 </main></div>;
}