'use client';
import React,{useMemo,useState} from 'react';
import dynamic from 'next/dynamic';
import {Activity,CandlestickChart,Info} from 'lucide-react';
import {AppHeaderWithSidebar} from '@/components/navigation-sidebar';
import {PairSelector} from '@/components/pair-selector';
const LiveKlineChart=dynamic(()=>import('@/components/live-kline-chart').then(m=>m.LiveKlineChart),{ssr:false,loading:()=> <div className="h-[min(66vh,620px)] min-h-[390px] animate-pulse rounded-xl border border-slate-800 bg-[#0B111D]"/>});
import {MARKET_PAIRS} from '@/lib/trading-data';
const TFS=['M1','M5','M15','M30','H1','H4','D1'];
export function LiveKlineWorkspace(){
 const [pair,setPair]=useState('XAU/USD');const [tf,setTf]=useState('H1');
 const info=useMemo(()=>MARKET_PAIRS.find(x=>x.symbol===pair),[pair]);const precision=info?.decimals??(pair.includes('JPY')?3:5);
 return <div className="min-h-screen bg-[#090D16]"><AppHeaderWithSidebar activeRoute="live-chart"/><main className="mx-auto w-full max-w-[1600px] space-y-4 px-3 py-4 sm:px-5 sm:py-6">
  <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="mb-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-[.16em] text-sky-400"><CandlestickChart className="h-3.5 w-3.5"/>Live market workspace</div><h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">Live Chart Analysis</h1><p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-400 sm:text-sm">Live candlesticks and historical market data, ready for model-assisted technical analysis.</p></div><span className="flex items-center gap-1.5 rounded-full border border-slate-800 bg-[#0D1320] px-3 py-1.5 text-[11px] text-slate-400"><Activity className="h-3.5 w-3.5 text-emerald-400"/>No screenshot required</span></div>
  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_180px]"><PairSelector value={pair} onChange={setPair}/><div><label htmlFor="live-chart-timeframe" className="mb-1.5 block text-xs font-medium text-slate-400">Timeframe</label><select id="live-chart-timeframe" value={tf} onChange={e=>setTf(e.target.value)} className="min-h-[50px] w-full rounded-xl border border-slate-800 bg-[#0D1320] px-3 text-sm font-semibold text-slate-100 outline-none focus:border-sky-500">{TFS.map(x=><option key={x}>{x}</option>)}</select></div></div>
  <LiveKlineChart key={pair+':'+tf} symbol={pair} timeframe={tf} precision={precision}/>
  <div className="flex items-start gap-2 rounded-xl border border-slate-800/70 bg-[#0D1320]/70 px-3 py-3 text-xs leading-relaxed text-slate-400"><Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400"/><p>The chart currently uses BiQuote's broker-aggregated mid-price feed. Historical candles are limited to the provider's rolling window. Model analysis, structured ICT annotations and Analyze-style signal results will be connected after the live chart and data feed are validated.</p></div>
 </main></div>;
}