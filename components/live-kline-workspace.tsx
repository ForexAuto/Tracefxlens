'use client';
import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import dynamic from 'next/dynamic';
import {RotateCcw,Trash2} from 'lucide-react';
import {StopConfirmDialog} from '@/components/stop-confirm-dialog';
import {ConfirmDialog} from '@/components/confirm-dialog';
import {analyzeMarketStructure,type MarketCandle} from '@/lib/live-market-structure';
import {analyzeSupplyDemand,type StrategyMode} from '@/lib/live-supply-demand';
import {downloadDesktopChartSnapshot} from '@/lib/desktop-chart-snapshot';
import {AppHeaderWithSidebar} from '@/components/navigation-sidebar';
import {LiveChartBelowDeck} from '@/components/live-chart-below-deck';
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
  <main className="mx-auto w-full max-w-[1600px] space-y-4 px-3 py-4 sm:px-5 sm:py-6">
   <div className="flex flex-wrap items-center justify-between gap-3">
    <div><h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl [text-wrap:balance]">Tracefx Live Chart</h1></div>
    <div role="tablist" aria-label="Chart strategy mode" className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0D1320] p-1 border border-slate-800/80">
     <button type="button" role="tab" aria-selected={strategyMode==='ms'} onClick={()=>handleStrategyModeChange('ms')} className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${strategyMode==='ms'?'bg-sky-500/20 text-sky-300':'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'}`}>Market Structure</button>
     <button type="button" role="tab" aria-selected={strategyMode==='snd'} onClick={()=>handleStrategyModeChange('snd')} className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${strategyMode==='snd'?'bg-sky-500/20 text-sky-300':'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'}`}>Supply &amp; Demand</button>
    </div>
   </div>
   <div className="[&_*]:!border-0">
    {preferencesLoaded?<LiveKlineChart symbol={pair} timeframe={tf} precision={precision} strategyMode={strategyMode} structure={structure} structureOverlayKey={structureOverlayKey} sndSnapshot={sndSnapshot} sndOverlayKey={sndOverlayKey} initialBars={marketBars} onPairChange={handlePairChange} onTimeframeChange={handleTimeframeChange} onBarsChange={setMarketBars}/>:<div className="h-[min(66svh,620px)] min-h-[390px] animate-pulse rounded-xl bg-[#0B111D] sm:h-[620px]"/>}
   </div>
   <LiveChartBelowDeck
    pair={pair}
    timeframe={tf}
    precision={precision}
    strategyMode={strategyMode}
    barCount={marketBars.length}
    structure={structure}
    sndSnapshot={sndSnapshot}
    signal={signal}
    generatedAt={generatedAt}
    isGenerating={isGenerating}
    signalError={signalError}
    isSnapshotting={isSnapshotting}
    snapshotError={snapshotError}
    onPrimaryAction={()=>isGenerating?requestStopGeneration():signal?setRegenerateConfirmOpen(true):void generateSignal()}
    onRequestClearSignal={()=>setClearSignalConfirmOpen(true)}
    onDownloadSnapshot={()=>void handleDownloadSnapshot()}
    onRetrySignal={()=>void generateSignal()}
   />
  </main>
  <StopConfirmDialog open={stopConfirmOpen&&isGenerating} selectedPair={pair} selectedTimeframe={tf} progressPct={0} onConfirmStop={confirmStopGeneration} onCancel={()=>setStopConfirmOpen(false)}/>
  <ConfirmDialog open={regenerateConfirmOpen} title={`Regenerate ${strategyMode==='snd'?'S&D':'Structure'} Signal?`} description={`This will run a fresh ${strategyMode==='snd'?'Supply & Demand':'Market Structure'} analysis using the latest available candles and replace the current signal for this mode. Your other strategy signal and History remain unchanged.`} confirmLabel="Regenerate Signal" cancelLabel="Keep Current Signal" variant="primary" icon={<RotateCcw className="h-4 w-4 text-sky-400"/>} onConfirm={()=>{setRegenerateConfirmOpen(false);void generateSignal();}} onCancel={()=>setRegenerateConfirmOpen(false)}/>
  <ConfirmDialog open={clearSignalConfirmOpen} title="Clear Generated Signal?" description={`This will remove the current ${pair} · ${tf} ${strategyMode==='snd'?'Supply & Demand':'Market Structure'} signal from this Live Chart workspace and its saved local copy. Your other strategy signal and History remain unchanged.`} confirmLabel="Clear Signal" cancelLabel="Keep Current Signal" variant="danger" icon={<Trash2 className="h-4 w-4 text-rose-400"/>} onConfirm={()=>{setClearSignalConfirmOpen(false);setSignal(null);setGeneratedAt(null);setSignalError(null);void clearLiveChartSignal(pair,tf,strategyMode);}} onCancel={()=>setClearSignalConfirmOpen(false)}/>
 </div>;
}
