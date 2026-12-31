'use client';
import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import dynamic from 'next/dynamic';
import {Activity,Layers,Sparkles,LoaderCircle,Square,RotateCcw,Trash2,Download} from 'lucide-react';
import {StopConfirmDialog} from '@/components/stop-confirm-dialog';
import {ConfirmDialog} from '@/components/confirm-dialog';
import {analyzeMarketStructure,formatStructurePrice,type MarketCandle} from '@/lib/live-market-structure';
import {analyzeSupplyDemand,type StrategyMode} from '@/lib/live-supply-demand';
import {downloadDesktopChartSnapshot} from '@/lib/desktop-chart-snapshot';
import {AppHeaderWithSidebar} from '@/components/navigation-sidebar';
import {SignalResult} from '@/components/signal-result';
import {recordSignalToHistory} from '@/lib/history-storage';
import type {TradingSignalResponse} from '@/lib/trading-data';
import {MARKET_PAIRS} from '@/lib/trading-data';
import {loadLiveChartSignal,saveLiveChartSignal,clearLiveChartSignal} from '@/lib/workspace-storage';
const LiveKlineChart=dynamic(()=>import('@/components/live-kline-chart').then(m=>m.LiveKlineChart),{ssr:false,loading:()=> <div className="h-[min(66svh,620px)] min-h-[390px] animate-pulse rounded-xl border border-slate-800 bg-[#0B111D] sm:h-[620px]"/>});
const TFS=['M1','M5','M15','M30','H1','H4','D1'];
const LIVE_CHART_PREFS_KEY='tracefx-live-chart-selection-v1';
const ACTIVE_MODEL_KEY='tracefxlens.active-analysis-model';
type ModelCode='FB'|'GS'|'GA'|'GM'|'QW'|'QM';
function readSelectedModel():ModelCode{
 try{const value=localStorage.getItem(ACTIVE_MODEL_KEY);if(value==='XK')return 'QM';if(value==='PR')return 'GS';return ['GS','GA','GM','QW','QM'].includes(value||'')?value as ModelCode:'FB';}catch{return 'FB';}
}
export function LiveKlineWorkspace(){
 const [pair,setPair]=useState('XAU/USD');
 const [tf,setTf]=useState('H1');
 const [strategyMode,setStrategyMode]=useState<StrategyMode>('ms');
 const [preferencesLoaded,setPreferencesLoaded]=useState(false);
 const [marketBars,setMarketBars]=useState<MarketCandle[]>([]);
 const [signal,setSignal]=useState<TradingSignalResponse|null>(null);
 const [isGenerating,setIsGenerating]=useState(false);
 const [stopConfirmOpen,setStopConfirmOpen]=useState(false);
 const [regenerateConfirmOpen,setRegenerateConfirmOpen]=useState(false);
 const [clearSignalConfirmOpen,setClearSignalConfirmOpen]=useState(false);
 const [signalError,setSignalError]=useState<string|null>(null);
 const [isSnapshotting,setIsSnapshotting]=useState(false);
 const [snapshotError,setSnapshotError]=useState<string|null>(null);
 const [generatedAt,setGeneratedAt]=useState<string|null>(null);
 const [selectedModel,setSelectedModel]=useState<ModelCode>('FB');
 const requestRef=useRef<AbortController|null>(null);
 const marketStructureRef=useRef<HTMLDetailsElement|null>(null);
 useEffect(()=>{
  const closeOnOutsideTap=(event:PointerEvent)=>{
   const target=event.target;
   if(marketStructureRef.current?.open&&target instanceof Node&&!marketStructureRef.current.contains(target))marketStructureRef.current.open=false;
  };
  document.addEventListener('pointerdown',closeOnOutsideTap,true);
  return()=>document.removeEventListener('pointerdown',closeOnOutsideTap,true);
 },[]);
 useEffect(()=>{
  try{
   const raw=localStorage.getItem(LIVE_CHART_PREFS_KEY);
   if(raw){const saved=JSON.parse(raw) as {pair?:unknown;timeframe?:unknown;strategyMode?:unknown};
    if(typeof saved.pair==='string'&&MARKET_PAIRS.some(item=>item.symbol===saved.pair))setPair(saved.pair);
    if(typeof saved.timeframe==='string'&&TFS.includes(saved.timeframe))setTf(saved.timeframe);
    if(saved.strategyMode==='snd'||saved.strategyMode==='ms')setStrategyMode(saved.strategyMode);
   }
  }catch{/* Ignore invalid local preferences. */}
  setSelectedModel(readSelectedModel());
  setPreferencesLoaded(true);
 },[]);
 useEffect(()=>{
  const sync=()=>setSelectedModel(readSelectedModel());
  window.addEventListener('storage',sync);window.addEventListener('focus',sync);window.addEventListener('tracefxlens:analysis-model-changed',sync);
  return()=>{window.removeEventListener('storage',sync);window.removeEventListener('focus',sync);window.removeEventListener('tracefxlens:analysis-model-changed',sync);};
 },[]);
 useEffect(()=>{
  if(!preferencesLoaded)return;
  try{localStorage.setItem(LIVE_CHART_PREFS_KEY,JSON.stringify({pair,timeframe:tf,strategyMode}));}catch{/* Storage may be unavailable. */}
 },[pair,tf,strategyMode,preferencesLoaded]);
 useEffect(()=>{
  if(!preferencesLoaded)return;let active=true;
  setSignal(null);setGeneratedAt(null);setSignalError(null);
  void loadLiveChartSignal(pair,tf,strategyMode).then(record=>{
   if(!active||!record)return;
   setSignal(record.signal);
   setGeneratedAt(record.generatedAt);
  });
  return()=>{active=false;};
 },[pair,tf,strategyMode,preferencesLoaded]);
 useEffect(()=>()=>{requestRef.current?.abort();},[]);
 const info=useMemo(()=>MARKET_PAIRS.find(x=>x.symbol===pair),[pair]);
 const precision=info?.decimals??(pair.includes('JPY')?3:5);
 const structure=useMemo(()=>analyzeMarketStructure(marketBars),[marketBars]);
 const structureOverlayKey=useMemo(()=>structure?JSON.stringify({lastTimestamp:structure.lastTimestamp,swingPoints:structure.swingPoints,findings:structure.findings}):'', [structure]);
 const sndSnapshot=useMemo(()=>analyzeSupplyDemand(marketBars),[marketBars]);
 const sndOverlayKey=useMemo(()=>sndSnapshot?JSON.stringify({lastTimestamp:sndSnapshot.lastTimestamp,zones:sndSnapshot.zones.map(z=>[z.id,z.state,z.touchCount])}):'', [sndSnapshot]);
 const handleStrategyModeChange=useCallback((next:StrategyMode)=>{
  if(next===strategyMode)return;
  requestRef.current?.abort();
  requestRef.current=null;
  setIsGenerating(false);
  setSignalError(null);
  setStrategyMode(next);
 },[strategyMode]);
 const handlePairChange=useCallback((next:string)=>{requestRef.current?.abort();setSignal(null);setSignalError(null);setMarketBars([]);setPair(next);},[]);
 const handleTimeframeChange=useCallback((next:string)=>{requestRef.current?.abort();setSignal(null);setSignalError(null);setMarketBars([]);setTf(next);},[]);
 const requestStopGeneration=()=>{if(isGenerating)setStopConfirmOpen(true);};
 const confirmStopGeneration=()=>{
  setStopConfirmOpen(false);
  const activeRequest=requestRef.current;
  if(activeRequest){activeRequest.abort();requestRef.current=null;}
  setIsGenerating(false);
  setSignalError(null);
 };
 const generateSignal=async()=>{
  if(marketBars.length<30||isGenerating)return;
  requestRef.current?.abort();
  const controller=new AbortController();requestRef.current=controller;
  setIsGenerating(true);setSignalError(null);
  try{
   const response=await fetch('/api/live-chart/signal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pair,timeframe:tf,strategyMode,selectedModel,candles:marketBars.slice(-400)}),signal:controller.signal,cache:'no-store'});
   const payload=await response.json();
   if(!response.ok)throw new Error(payload.error||'Signal generation failed.');
   const nextSignal=payload.signal as TradingSignalResponse;
   if(!nextSignal||!nextSignal.isValidChart)throw new Error('The signal service returned an invalid result.');
   const createdAt=new Date().toISOString();
   await saveLiveChartSignal(pair,tf,nextSignal,createdAt,strategyMode);
   setSignal(nextSignal);setGeneratedAt(createdAt);
   void recordSignalToHistory(nextSignal,null);
  }catch(error){
   if(controller.signal.aborted)return;
   setSignalError(error instanceof Error?error.message:'Signal generation failed. Please try again.');
  }finally{
   if(requestRef.current===controller){requestRef.current=null;setIsGenerating(false);}
  }
 };
 const handleDownloadSnapshot=async()=>{
  if(marketBars.length<2||isSnapshotting)return;
  setIsSnapshotting(true);
  setSnapshotError(null);
  try{
   await downloadDesktopChartSnapshot({symbol:pair,timeframe:tf,precision,bars:marketBars,strategyMode,structure,sndSnapshot});
  }catch(error){
   setSnapshotError(error instanceof Error?error.message:'Snapshot download failed.');
  }finally{
   setIsSnapshotting(false);
  }
 };
 return <div className="min-h-screen bg-[#090D16]">
  <AppHeaderWithSidebar activeRoute="live-chart"/>
  <main className="mx-auto w-full max-w-[1600px] space-y-4 px-3 py-4 sm:px-5 sm:py-6 [&_*]:!border-0">
   <div className="flex flex-wrap items-center justify-between gap-3">
    <div><h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl [text-wrap:balance]">Tracefx Live Chart</h1></div>
    <div role="tablist" aria-label="Chart strategy mode" className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0D1320] p-1">
     <button type="button" role="tab" aria-selected={strategyMode==='ms'} onClick={()=>handleStrategyModeChange('ms')} className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${strategyMode==='ms'?'bg-sky-500/20 text-sky-300':'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'}`}>Market Structure</button>
     <button type="button" role="tab" aria-selected={strategyMode==='snd'} onClick={()=>handleStrategyModeChange('snd')} className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${strategyMode==='snd'?'bg-sky-500/20 text-sky-300':'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'}`}>Supply &amp; Demand</button>
    </div>
   </div>
   {preferencesLoaded?<LiveKlineChart symbol={pair} timeframe={tf} precision={precision} strategyMode={strategyMode} structure={structure} structureOverlayKey={structureOverlayKey} sndSnapshot={sndSnapshot} sndOverlayKey={sndOverlayKey} initialBars={marketBars} onPairChange={handlePairChange} onTimeframeChange={handleTimeframeChange} onBarsChange={setMarketBars}/>:<div className="h-[min(66svh,620px)] min-h-[390px] animate-pulse rounded-xl border border-slate-800 bg-[#0B111D] sm:h-[620px]"/>}
   <section className="rounded-xl border border-slate-800/70 bg-[#0D1320]/70 p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-start gap-2">
     <button type="button" onClick={()=>isGenerating?requestStopGeneration():signal?setRegenerateConfirmOpen(true):void generateSignal()} disabled={marketBars.length<30} className={`inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${isGenerating?'bg-rose-500/15 text-rose-200 hover:bg-rose-500/25':'bg-sky-500 text-slate-950 hover:bg-sky-400'}`}>
      {isGenerating?<><Square className="h-3.5 w-3.5 fill-current"/>Stop</>:signal?<><RotateCcw className="h-3.5 w-3.5"/>Regenerate</>:<><Sparkles className="h-3.5 w-3.5"/>Generate Signal</>}
     </button>
     <button type="button" onClick={()=>setClearSignalConfirmOpen(true)} disabled={!signal||isGenerating} className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-lg bg-rose-500/10 px-4 py-2 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40">
      <Trash2 className="h-3.5 w-3.5"/>Clear
     </button>
     <button type="button" onClick={()=>void handleDownloadSnapshot()} disabled={marketBars.length<2||isSnapshotting} className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-lg bg-slate-800/80 px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40">
      {isSnapshotting?<><LoaderCircle className="h-3.5 w-3.5 animate-spin"/>Capturing…</>:<><Download className="h-3.5 w-3.5"/>Download Snapshot</>}
     </button>
    </div>
    {marketBars.length<30&&<p className="mt-3 text-[11px] text-amber-300/80">Waiting for at least 30 valid candles before signal generation is enabled.</p>}
    {signalError&&<p role="alert" className="mt-3 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs leading-relaxed text-rose-300">{signalError}</p>}
    {snapshotError&&<p role="alert" className="mt-3 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs leading-relaxed text-rose-300">{snapshotError}</p>}
    {isGenerating&&<div className="mt-3 flex items-center gap-2 text-xs text-sky-300"><LoaderCircle className="h-3.5 w-3.5 animate-spin"/>{strategyMode==='snd'?'Evaluating demand/supply bases, freshness, curve location, session and news…':'Evaluating price action, active structure, volatility, session and news…'}</div>}
    {signal&&<div className="mt-4 border-t border-slate-800/80 pt-4">
     <SignalResult signal={signal} analysisMode="single" stages={[]} progressPct={100} isRejected={false} isStopped={false} isLoading={false} isCompleting={false} error={null} selectedPair={pair} selectedTimeframe={tf} hasChart={marketBars.length>=30} onStopAnalysis={()=>{}} onTriggerUpload={()=>{}} onRetry={()=>void generateSignal()}/>
     {generatedAt&&<p className="mt-3 text-[10px] text-slate-600">{strategyMode==='snd'?'Supply & Demand':'Market Structure'} · Generated {new Date(generatedAt).toLocaleString()}</p>}
    </div>}
   </section>
   <details ref={marketStructureRef} className="rounded-xl border border-slate-800/70 bg-[#0D1320]/70 p-3 sm:p-4">
    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
     <div className="flex items-center gap-2">
      {strategyMode==='snd'?<Layers className="h-4 w-4 text-sky-400"/>:<Activity className="h-4 w-4 text-sky-400"/>}
      <h2 className="text-sm font-semibold text-slate-100">{strategyMode==='snd'?'Supply & Demand':'Market Structure'}</h2>
      <span className="text-[10px] text-slate-500">OHLC-derived · {tf}</span>
     </div>
     <span className="text-[10px] text-slate-500">Expand</span>
    </summary>
    {strategyMode==='snd'?<div className="mt-3">
     {!sndSnapshot?<p className="text-xs text-slate-500">Waiting for enough historical candles to detect Supply &amp; Demand bases…</p>:<>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
       <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Control bias</p><p className={`mt-1 text-base font-semibold ${sndSnapshot.bias==='Demand Control'?'text-emerald-400':sndSnapshot.bias==='Supply Control'?'text-rose-400':'text-slate-200'}`}>{sndSnapshot.bias}</p></div>
       <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Curve location</p><p className="mt-1 font-mono text-sm tabular-nums text-slate-100">{sndSnapshot.curveLocation}{sndSnapshot.curvePercentile!==null?` · ${sndSnapshot.curvePercentile}%`:''}</p></div>
       <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Nearest demand</p><p className="mt-1 font-mono text-sm tabular-nums text-emerald-300">{sndSnapshot.nearestDemand?`${formatStructurePrice(sndSnapshot.nearestDemand.distal,precision)}–${formatStructurePrice(sndSnapshot.nearestDemand.proximal,precision)}`:'—'}</p></div>
       <div className="rounded-lg bg-slate-900/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">Nearest supply</p><p className="mt-1 font-mono text-sm tabular-nums text-rose-300">{sndSnapshot.nearestSupply?`${formatStructurePrice(sndSnapshot.nearestSupply.proximal,precision)}–${formatStructurePrice(sndSnapshot.nearestSupply.distal,precision)}`:'—'}</p></div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
       <span>{sndSnapshot.demandCount} demand · {sndSnapshot.supplyCount} supply · {sndSnapshot.freshCount} fresh · {sndSnapshot.testedCount} tested</span>
       <span className="font-mono tabular-nums">{sndSnapshot.roomToSupplyAtr!==null?`Room ↑ ${sndSnapshot.roomToSupplyAtr.toFixed(1)}×ATR`:''}{sndSnapshot.roomToSupplyAtr!==null&&sndSnapshot.roomToDemandAtr!==null?' · ':''}{sndSnapshot.roomToDemandAtr!==null?`Room ↓ ${sndSnapshot.roomToDemandAtr.toFixed(1)}×ATR`:''}</span>
      </div>
      {sndSnapshot.zones.length>0?<div className="mt-2 overflow-x-auto"><table className="w-full min-w-[460px] text-left text-xs"><thead><tr className="text-[10px] uppercase tracking-wider text-slate-500"><th className="py-2 pr-3 font-medium">Pattern</th><th className="py-2 pr-3 font-medium">Side</th><th className="py-2 pr-3 font-medium">Status</th><th className="py-2 pr-3 text-right font-medium">Distal–Proximal</th><th className="py-2 text-right font-medium">Departure</th></tr></thead><tbody className="divide-y divide-slate-800/70">{sndSnapshot.zones.map(zone=><tr key={zone.id}><td className="py-2 pr-3 font-mono font-semibold text-slate-200">{zone.pattern}<span className="ml-1.5 font-sans text-[10px] font-normal text-slate-500">{zone.category}</span></td><td className={`py-2 pr-3 font-semibold ${zone.kind==='Demand'?'text-emerald-400':'text-rose-400'}`}>{zone.kind}</td><td className="py-2 pr-3 text-slate-300">{zone.state==='fresh'?'Fresh':`Tested · ${zone.touchCount}×`}</td><td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">{formatStructurePrice(Math.min(zone.distal,zone.proximal),precision)}–{formatStructurePrice(Math.max(zone.distal,zone.proximal),precision)}</td><td className="py-2 text-right font-mono tabular-nums text-slate-400">{zone.departureAtrMultiple.toFixed(2)}× ATR</td></tr>)}</tbody></table></div>:<p className="mt-3 text-xs text-slate-500">No unbroken Supply or Demand zones detected in the loaded history.</p>}
     </>}
    </div>:<div className="mt-3">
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
    </div>}
   </details>
  </main>
  <StopConfirmDialog open={stopConfirmOpen&&isGenerating} selectedPair={pair} selectedTimeframe={tf} progressPct={0} onConfirmStop={confirmStopGeneration} onCancel={()=>setStopConfirmOpen(false)}/>
  <ConfirmDialog open={regenerateConfirmOpen} title={`Regenerate ${strategyMode==='snd'?'S&D':'Structure'} Signal?`} description={`This will run a fresh ${strategyMode==='snd'?'Supply & Demand':'Market Structure'} analysis using the latest available candles and replace the current signal for this mode. Your other strategy signal and History remain unchanged.`} confirmLabel="Regenerate Signal" cancelLabel="Keep Current Signal" variant="primary" icon={<RotateCcw className="h-4 w-4 text-sky-400"/>} onConfirm={()=>{setRegenerateConfirmOpen(false);void generateSignal();}} onCancel={()=>setRegenerateConfirmOpen(false)}/>
  <ConfirmDialog open={clearSignalConfirmOpen} title="Clear Generated Signal?" description={`This will remove the current ${pair} · ${tf} ${strategyMode==='snd'?'Supply & Demand':'Market Structure'} signal from this Live Chart workspace and its saved local copy. Your other strategy signal and History remain unchanged.`} confirmLabel="Clear Signal" cancelLabel="Keep Current Signal" variant="danger" icon={<Trash2 className="h-4 w-4 text-rose-400"/>} onConfirm={()=>{setClearSignalConfirmOpen(false);setSignal(null);setGeneratedAt(null);setSignalError(null);void clearLiveChartSignal(pair,tf,strategyMode);}} onCancel={()=>setClearSignalConfirmOpen(false)}/>
 </div>;
}
