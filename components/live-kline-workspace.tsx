'use client';
import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import dynamic from 'next/dynamic';
import {RotateCcw,Trash2} from 'lucide-react';
import {StopConfirmDialog} from '@/components/stop-confirm-dialog';
import {ConfirmDialog} from '@/components/confirm-dialog';
import {analyzeMarketStructure,type MarketCandle} from '@/lib/live-market-structure';
import {analyzeSupplyDemand,type StrategyMode} from '@/lib/live-supply-demand';
import {
 buildAlertFingerprint,
 buildMonitorBaseline,
 CANDLE_CLOSE_MIN_GAP_MS,
 clearMonitorMemory,
 detectMonitorTrigger,
 EVENT_COOLDOWN_MS,
 formatNextCandleClose,
 loadMonitorMemory,
 MAX_MONITOR_LOG_ENTRIES,
 MAX_RECENT_CHECKS,
 pruneExpiredFingerprints,
 saveMonitorMemory,
 type MonitorBaseline,
 type MonitorCheckSummary,
 type MonitorLogEntry,
 type MonitorMemoryRecord,
 type MonitorMinConfidence,
 type MonitorStatus,
 type MonitorTelegramOutcome,
 type MonitorThesis,
 type MonitorThesisTransition,
 type MonitorTrigger,
} from '@/lib/live-market-monitor';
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
const MONITOR_PREFS_KEY='tracefx-live-chart-monitor-prefs-v1';
const ACTIVE_MODEL_KEY='tracefxlens.active-analysis-model';
type ModelCode='FB'|'GS'|'GA'|'GM'|'QW'|'QM';
function readSelectedModel():ModelCode{
 try{const value=localStorage.getItem(ACTIVE_MODEL_KEY);if(value==='XK')return 'QM';if(value==='PR')return 'GS';return ['GS','GA','GM','QW','QM'].includes(value||'')?value as ModelCode:'FB';}catch{return 'FB';}
}
function readMonitorMinConfidence():MonitorMinConfidence{
 try{const raw=localStorage.getItem(MONITOR_PREFS_KEY);if(!raw)return 65;const parsed=JSON.parse(raw) as {minConfidence?:unknown};return parsed.minConfidence===0||parsed.minConfidence===65||parsed.minConfidence===75?parsed.minConfidence:65;}catch{return 65;}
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
 const [stopMonitorConfirmOpen,setStopMonitorConfirmOpen]=useState(false);
 const [resetThesisConfirmOpen,setResetThesisConfirmOpen]=useState(false);
 const [signalError,setSignalError]=useState<string|null>(null);
 const [isSnapshotting,setIsSnapshotting]=useState(false);
 const [snapshotError,setSnapshotError]=useState<string|null>(null);
 const [generatedAt,setGeneratedAt]=useState<string|null>(null);
 const [selectedModel,setSelectedModel]=useState<ModelCode>('FB');
 const [monitorEnabled,setMonitorEnabled]=useState(false);
 const [monitorStatus,setMonitorStatus]=useState<MonitorStatus>('idle');
 const [monitorLastTrigger,setMonitorLastTrigger]=useState<string|null>(null);
 const [monitorCountdown,setMonitorCountdown]=useState('—');
 const [monitorEvalCount,setMonitorEvalCount]=useState(0);
 const [monitorAlertsSent,setMonitorAlertsSent]=useState(0);
 const [monitorMinConfidence,setMonitorMinConfidence]=useState<MonitorMinConfidence>(65);
 const [monitorNotice,setMonitorNotice]=useState<string|null>(null);
 const [monitorLog,setMonitorLog]=useState<MonitorLogEntry[]>([]);
 const [monitorThesis,setMonitorThesis]=useState<MonitorThesis|null>(null);
 const requestRef=useRef<AbortController|null>(null);
 const monitorAbortRef=useRef<AbortController|null>(null);
 const monitorBaselineRef=useRef<MonitorBaseline|null>(null);
 const monitorMemoryRef=useRef<MonitorMemoryRecord|null>(null);
 const monitorInFlightRef=useRef(false);
 const lastMonitorEvalAtRef=useRef(0);
 const alertFingerprintsRef=useRef<Map<string,number>>(new Map());
 const transitionAlertsSentRef=useRef<Set<string>>(new Set());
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
  setMonitorMinConfidence(readMonitorMinConfidence());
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
   if(!active)return;
   const savedMem=loadMonitorMemory(pair,tf,strategyMode);
   monitorMemoryRef.current=savedMem;
   setMonitorThesis(savedMem?.thesis??null);
   if(!record)return;
   setSignal(record.signal);
   setGeneratedAt(record.generatedAt);
  });
  return()=>{active=false;};
 },[pair,tf,strategyMode,preferencesLoaded]);
 useEffect(()=>{return()=>{requestRef.current?.abort();monitorAbortRef.current?.abort();};},[]);
 const info=useMemo(()=>MARKET_PAIRS.find(x=>x.symbol===pair),[pair]);
 const precision=info?.decimals??(pair.includes('JPY')?3:5);
 const structure=useMemo(()=>analyzeMarketStructure(marketBars),[marketBars]);
 const structureOverlayKey=useMemo(()=>structure?JSON.stringify({lastTimestamp:structure.lastTimestamp,swingPoints:structure.swingPoints,findings:structure.findings}):'', [structure]);
 const sndSnapshot=useMemo(()=>analyzeSupplyDemand(marketBars),[marketBars]);
 const sndOverlayKey=useMemo(()=>sndSnapshot?JSON.stringify({lastTimestamp:sndSnapshot.lastTimestamp,zones:sndSnapshot.zones.map(z=>[z.id,z.state,z.touchCount])}):'', [sndSnapshot]);
 const monitorContextRef=useRef({pair,tf,precision,strategyMode,selectedModel,marketBars,structure,sndSnapshot,monitorMinConfidence});
 useEffect(()=>{
  monitorContextRef.current={pair,tf,precision,strategyMode,selectedModel,marketBars,structure,sndSnapshot,monitorMinConfidence};
 },[pair,tf,precision,strategyMode,selectedModel,marketBars,structure,sndSnapshot,monitorMinConfidence]);
 const pauseMonitorForSwitch=useCallback((label:string)=>{
  if(!monitorEnabled)return;
  monitorAbortRef.current?.abort();
  monitorAbortRef.current=null;
  monitorInFlightRef.current=false;
  monitorBaselineRef.current=null;
  setMonitorEnabled(false);
  setMonitorStatus('paused');
  setMonitorNotice(`Monitoring paused after switching ${label}. Click Start Monitor to watch the new chart.`);
 },[monitorEnabled]);
 const handleStrategyModeChange=useCallback((next:StrategyMode)=>{
  if(next===strategyMode)return;
  requestRef.current?.abort();
  requestRef.current=null;
  setIsGenerating(false);
  setSignalError(null);
  pauseMonitorForSwitch('strategy mode');
  setStrategyMode(next);
 },[strategyMode,pauseMonitorForSwitch]);
 const handlePairChange=useCallback((next:string)=>{requestRef.current?.abort();setSignal(null);setSignalError(null);setMarketBars([]);pauseMonitorForSwitch('pair');setPair(next);},[pauseMonitorForSwitch]);
 const handleTimeframeChange=useCallback((next:string)=>{requestRef.current?.abort();setSignal(null);setSignalError(null);setMarketBars([]);pauseMonitorForSwitch('timeframe');setTf(next);},[pauseMonitorForSwitch]);
 const appendMonitorLog=useCallback((entry:MonitorLogEntry)=>{
  setMonitorLog(prev=>[entry,...prev].slice(0,MAX_MONITOR_LOG_ENTRIES));
 },[]);
 const handleChangeMinConfidence=useCallback((next:MonitorMinConfidence)=>{
  setMonitorMinConfidence(next);
  try{localStorage.setItem(MONITOR_PREFS_KEY,JSON.stringify({minConfidence:next}));}catch{/* Storage may be unavailable. */}
 },[]);
 const runMonitorEvaluation=useCallback(async(trigger:MonitorTrigger,phaseOverride?:'initial'|'follow_up')=>{
  const ctx=monitorContextRef.current;
  if(ctx.marketBars.length<30||monitorInFlightRef.current)return;
  monitorInFlightRef.current=true;
  lastMonitorEvalAtRef.current=Date.now();
  monitorAbortRef.current?.abort();
  const controller=new AbortController();
  monitorAbortRef.current=controller;
  const existingMemory=phaseOverride==='initial'?null:monitorMemoryRef.current;
  const phase:'initial'|'follow_up'=phaseOverride??(existingMemory?.thesis?'follow_up':'initial');
  setMonitorStatus('evaluating');
  setMonitorLastTrigger(trigger.reason);
  setMonitorEvalCount(c=>c+1);
  try{
   const response=await fetch('/api/live-chart/signal',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
     pair:ctx.pair,
     timeframe:ctx.tf,
     strategyMode:ctx.strategyMode,
     selectedModel:ctx.selectedModel,
     candles:ctx.marketBars.slice(-400),
     monitorContext:{
      phase,
      triggerReason:trigger.reason,
      previousThesis:phase==='follow_up'?existingMemory?.thesis??null:null,
      recentChecks:phase==='follow_up'?existingMemory?.recentChecks??[]:[],
     },
    }),
    signal:controller.signal,
    cache:'no-store',
   });
   const payload=await response.json() as {
    error?:string;
    signal?:TradingSignalResponse;
    monitorThesis?:MonitorThesis;
    thesisTransition?:MonitorThesisTransition;
   };
   if(!response.ok)throw new Error(payload.error||'Monitor evaluation failed.');
   const nextSignal=payload.signal;
   if(!nextSignal||!nextSignal.isValidChart)throw new Error('Invalid signal response.');
   const confidence=typeof nextSignal.signalConfidence==='number'?Math.round(nextSignal.signalConfidence):null;
   const transition=payload.thesisTransition??(phase==='initial'?'initial':'holding');
   const updatedThesis=payload.monitorThesis??null;
   const prevBias=existingMemory?.thesis.bias??'Neutral';
   const nowMs=Date.now();
   const lastBarPrice=ctx.marketBars[ctx.marketBars.length-1]?.close??0;
   if(updatedThesis){
    const summary:MonitorCheckSummary={
     timestamp:nowMs,
     source:trigger.source,
     triggerReason:trigger.reason,
     price:lastBarPrice,
     verdict:nextSignal.signalType==='BUY'||nextSignal.signalType==='SELL'?nextSignal.signalType:'HOLD',
     bias:updatedThesis.bias,
     thesisStatus:updatedThesis.status,
     note:updatedThesis.deltaNote,
    };
    const nextMemory:MonitorMemoryRecord={
     thesis:updatedThesis,
     recentChecks:[...(existingMemory?.recentChecks??[]),summary].slice(-MAX_RECENT_CHECKS),
    };
    monitorMemoryRef.current=nextMemory;
    setMonitorThesis(updatedThesis);
    saveMonitorMemory(ctx.pair,ctx.tf,ctx.strategyMode,nextMemory);
   }
   let outcome:MonitorTelegramOutcome='quiet';
   let note:string|undefined=updatedThesis?updatedThesis.deltaNote:undefined;
   if(nextSignal.signalType==='BUY'||nextSignal.signalType==='SELL'){
    const createdAt=new Date().toISOString();
    await saveLiveChartSignal(ctx.pair,ctx.tf,nextSignal,createdAt,ctx.strategyMode);
    setSignal(nextSignal);
    setGeneratedAt(createdAt);
    void recordSignalToHistory(nextSignal,null);
    pruneExpiredFingerprints(alertFingerprintsRef.current,nowMs);
    if(ctx.monitorMinConfidence>0&&(confidence===null||confidence<ctx.monitorMinConfidence)){
     outcome='below_gate';
     note=`Need ${ctx.monitorMinConfidence}%+`;
    }else{
     const fingerprint=buildAlertFingerprint(ctx.pair,ctx.tf,ctx.strategyMode,ctx.precision,nextSignal);
     if(alertFingerprintsRef.current.has(fingerprint)){
      outcome='duplicate';
      note='Same setup within 30m';
     }else{
      const alertRes=await fetch('/api/live-chart/monitor-alert',{
       method:'POST',
       headers:{'Content-Type':'application/json'},
       body:JSON.stringify({
        alertKind:'signal',
        pair:ctx.pair,
        timeframe:ctx.tf,
        strategyMode:ctx.strategyMode,
        triggerSource:trigger.source,
        triggerReason:trigger.reason,
        signalType:nextSignal.signalType,
        orderType:nextSignal.orderType,
        signalConfidence:nextSignal.signalConfidence,
        entryPrice:nextSignal.entryPrice,
        stopLoss:nextSignal.stopLoss,
        takeProfit1:nextSignal.takeProfit1,
        takeProfit2:nextSignal.takeProfit2,
        takeProfit3:nextSignal.takeProfit3,
        preferredTakeProfit:nextSignal.preferredTakeProfit,
        riskRewardRatio:nextSignal.riskRewardRatio,
        invalidationCondition:nextSignal.invalidationCondition,
        deltaNote:updatedThesis?.deltaNote||'',
       }),
       signal:controller.signal,
      });
      const alertData=await alertRes.json().catch(()=>null) as {ok?:boolean;error?:string}|null;
      if(!alertRes.ok||!alertData?.ok){
       outcome='failed';
       note=alertData?.error||'Telegram delivery failed.';
      }else{
       outcome='sent';
       alertFingerprintsRef.current.set(fingerprint,nowMs);
       setMonitorAlertsSent(c=>c+1);
      }
     }
    }
   }else if((transition==='invalidated'||transition==='bias_flipped')&&updatedThesis){
    const transKey=`${ctx.pair}|${ctx.tf}|${ctx.strategyMode}|${transition}|${updatedThesis.revision}`;
    if(transitionAlertsSentRef.current.has(transKey)){
     outcome='duplicate';
     note='Alert already sent for this revision';
    }else{
     const alertRes=await fetch('/api/live-chart/monitor-alert',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
       alertKind:transition,
       pair:ctx.pair,
       timeframe:ctx.tf,
       strategyMode:ctx.strategyMode,
       triggerReason:trigger.reason,
       previousBias:prevBias,
       nextBias:updatedThesis.bias,
       deltaNote:updatedThesis.deltaNote,
       summary:updatedThesis.summary,
       waitingFor:updatedThesis.waitingFor,
       invalidationPrice:updatedThesis.invalidationPrice!==null?updatedThesis.invalidationPrice.toFixed(ctx.precision):'',
      }),
      signal:controller.signal,
     });
     const alertData=await alertRes.json().catch(()=>null) as {ok?:boolean;error?:string}|null;
     if(!alertRes.ok||!alertData?.ok){
      outcome='failed';
      note=alertData?.error||'Telegram delivery failed.';
     }else{
      outcome=transition==='invalidated'?'sent_invalidated':'sent_flipped';
      transitionAlertsSentRef.current.add(transKey);
      setMonitorAlertsSent(c=>c+1);
      note=transition==='invalidated'?`Thesis invalidated`:`${prevBias} → ${updatedThesis.bias}`;
     }
    }
   }
   appendMonitorLog({
    id:`${Date.now()}-${Math.random().toString(36).slice(2,7)}`,
    timestamp:Date.now(),
    source:trigger.source,
    reason:trigger.reason,
    verdict:nextSignal.signalType,
    orderType:nextSignal.orderType,
    confidence,
    transition,
    telegram:outcome,
    note:note?note.slice(0,90):undefined,
   });
  }catch(error){
   if(controller.signal.aborted)return;
   appendMonitorLog({id:`${Date.now()}-${Math.random().toString(36).slice(2,7)}`,timestamp:Date.now(),source:trigger.source,reason:trigger.reason,verdict:'ERROR',confidence:null,telegram:'error',note:error instanceof Error?error.message:'Evaluation failed.'});
  }finally{
   if(monitorAbortRef.current===controller){
    monitorAbortRef.current=null;
    monitorInFlightRef.current=false;
    setMonitorStatus(prev=>prev==='evaluating'?'cooldown':prev);
   }
  }
 },[appendMonitorLog]);
 const handleToggleMonitor=useCallback(()=>{
  if(monitorEnabled){
   monitorAbortRef.current?.abort();
   monitorAbortRef.current=null;
   monitorInFlightRef.current=false;
   monitorBaselineRef.current=null;
   setMonitorEnabled(false);
   setMonitorStatus('paused');
   setMonitorNotice(null);
   return;
  }
  const ctx=monitorContextRef.current;
  if(ctx.marketBars.length<30)return;
  monitorBaselineRef.current=buildMonitorBaseline(ctx.strategyMode,ctx.marketBars,ctx.structure,ctx.sndSnapshot);
  setMonitorCountdown(formatNextCandleClose(ctx.marketBars[ctx.marketBars.length-1]?.timestamp,ctx.tf,Date.now()));
  setMonitorEnabled(true);
  const savedMem=loadMonitorMemory(ctx.pair,ctx.tf,ctx.strategyMode);
  if(savedMem?.thesis){
   monitorMemoryRef.current=savedMem;
   setMonitorThesis(savedMem.thesis);
   setMonitorStatus('watching');
   setMonitorNotice(`Resumed saved thesis (Check #${savedMem.thesis.checkCount}). Click Reset Thesis for a fresh opening analysis.`);
   lastMonitorEvalAtRef.current=0;
   return;
  }
  setMonitorNotice(null);
  void runMonitorEvaluation({source:'initial',reason:'Opening monitor analysis',timestamp:Date.now()},'initial');
 },[monitorEnabled,runMonitorEvaluation]);
 const handleResetMonitorThesis=useCallback(()=>{
  const ctx=monitorContextRef.current;
  monitorAbortRef.current?.abort();
  monitorAbortRef.current=null;
  monitorInFlightRef.current=false;
  clearMonitorMemory(ctx.pair,ctx.tf,ctx.strategyMode);
  monitorMemoryRef.current=null;
  setMonitorThesis(null);
  setMonitorNotice(null);
  lastMonitorEvalAtRef.current=0;
  if(monitorEnabled&&ctx.marketBars.length>=30){
   monitorBaselineRef.current=buildMonitorBaseline(ctx.strategyMode,ctx.marketBars,ctx.structure,ctx.sndSnapshot);
   void runMonitorEvaluation({source:'initial',reason:'Fresh thesis reset',timestamp:Date.now()},'initial');
  }
 },[monitorEnabled,runMonitorEvaluation]);
 useEffect(()=>{
  if(!monitorEnabled)return;
  const tick=()=>{
   const ctx=monitorContextRef.current;
   const nowMs=Date.now();
   const lastBar=ctx.marketBars[ctx.marketBars.length-1];
   setMonitorCountdown(formatNextCandleClose(lastBar?.timestamp,ctx.tf,nowMs));
   if(monitorInFlightRef.current)return;
   const baseline=monitorBaselineRef.current??buildMonitorBaseline(ctx.strategyMode,ctx.marketBars,ctx.structure,ctx.sndSnapshot);
   const {stale,trigger,nextBaseline}=detectMonitorTrigger(
    baseline,
    ctx.strategyMode,
    ctx.tf,
    ctx.marketBars,
    ctx.structure,
    ctx.sndSnapshot,
    nowMs,
    {watchLevels:monitorMemoryRef.current?.thesis.watchLevels,precision:ctx.precision},
   );
   monitorBaselineRef.current=nextBaseline;
   if(stale){
    setMonitorStatus('stale');
    return;
   }
   const elapsed=nowMs-lastMonitorEvalAtRef.current;
   const requiredGap=trigger?.source==='candle_close'||trigger?.source==='watch_level'?CANDLE_CLOSE_MIN_GAP_MS:EVENT_COOLDOWN_MS;
   if(trigger&&elapsed>=requiredGap){
    if(trigger.watchLevelId&&monitorMemoryRef.current){
     const updatedLevels=monitorMemoryRef.current.thesis.watchLevels.map(w=>w.id===trigger.watchLevelId?{...w,triggered:true}:w);
     const updatedMem:MonitorMemoryRecord={
      thesis:{...monitorMemoryRef.current.thesis,watchLevels:updatedLevels},
      recentChecks:monitorMemoryRef.current.recentChecks,
     };
     monitorMemoryRef.current=updatedMem;
     setMonitorThesis(updatedMem.thesis);
     saveMonitorMemory(ctx.pair,ctx.tf,ctx.strategyMode,updatedMem);
    }
    void runMonitorEvaluation(trigger,'follow_up');
    return;
   }
   if(lastMonitorEvalAtRef.current>0&&elapsed<EVENT_COOLDOWN_MS){
    setMonitorStatus('cooldown');
   }else{
    setMonitorStatus('watching');
   }
  };
  const timer=window.setInterval(tick,1000);
  return()=>window.clearInterval(timer);
 },[monitorEnabled,runMonitorEvaluation]);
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
  <main className="w-full space-y-5 py-4 sm:py-6 [&_*]:!border-0">
   <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
    <div><h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl [text-wrap:balance]">Tracefx Live Chart</h1></div>
    <div role="tablist" aria-label="Chart strategy mode" className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0D1320] p-1">
     <button type="button" role="tab" aria-selected={strategyMode==='ms'} onClick={()=>handleStrategyModeChange('ms')} className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${strategyMode==='ms'?'bg-sky-500/20 text-sky-300':'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'}`}>Market Structure</button>
     <button type="button" role="tab" aria-selected={strategyMode==='snd'} onClick={()=>handleStrategyModeChange('snd')} className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${strategyMode==='snd'?'bg-sky-500/20 text-sky-300':'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'}`}>Supply &amp; Demand</button>
    </div>
   </div>
   <div className="w-full px-3 sm:px-0">
    {preferencesLoaded?<LiveKlineChart symbol={pair} timeframe={tf} precision={precision} strategyMode={strategyMode} structure={structure} structureOverlayKey={structureOverlayKey} sndSnapshot={sndSnapshot} sndOverlayKey={sndOverlayKey} initialBars={marketBars} onPairChange={handlePairChange} onTimeframeChange={handleTimeframeChange} onBarsChange={setMarketBars}/>:<div className="h-[min(66svh,620px)] min-h-[390px] animate-pulse bg-[#0B111D] sm:h-[620px]"/>}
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
    monitorEnabled={monitorEnabled}
    monitorStatus={monitorStatus}
    monitorLastTrigger={monitorLastTrigger}
    monitorCountdown={monitorCountdown}
    monitorEvalCount={monitorEvalCount}
    monitorAlertsSent={monitorAlertsSent}
    monitorMinConfidence={monitorMinConfidence}
    monitorNotice={monitorNotice}
    monitorLog={monitorLog}
    monitorThesis={monitorThesis}
    onToggleMonitor={()=>monitorEnabled?setStopMonitorConfirmOpen(true):handleToggleMonitor()}
    onChangeMinConfidence={handleChangeMinConfidence}
    onClearMonitorLog={()=>setMonitorLog([])}
    onResetMonitorThesis={()=>setResetThesisConfirmOpen(true)}
   />
  </main>
  <StopConfirmDialog open={stopConfirmOpen&&isGenerating} selectedPair={pair} selectedTimeframe={tf} progressPct={0} onConfirmStop={confirmStopGeneration} onCancel={()=>setStopConfirmOpen(false)}/>
  <ConfirmDialog open={stopMonitorConfirmOpen} title="Stop Market Monitor?" description={`Monitoring for ${pair} · ${tf} will stop. Your saved thesis and monitoring history will remain available when you start the monitor again.`} confirmLabel="Stop Monitor" cancelLabel="Keep Monitoring" variant="warning" icon={<Radar className="h-4 w-4 text-amber-400"/>} onConfirm={()=>{setStopMonitorConfirmOpen(false);handleToggleMonitor();}} onCancel={()=>setStopMonitorConfirmOpen(false)}/>
  <ConfirmDialog open={resetThesisConfirmOpen} title="Reset Monitor Thesis?" description={`This will erase the saved ${pair} · ${tf} ${strategyMode==='snd'?'Supply & Demand':'Market Structure'} thesis and start a fresh opening analysis. Monitoring will remain active if it is currently running.`} confirmLabel="Reset Thesis" cancelLabel="Keep Thesis" variant="danger" icon={<RotateCcw className="h-4 w-4 text-rose-400"/>} onConfirm={()=>{setResetThesisConfirmOpen(false);handleResetMonitorThesis();}} onCancel={()=>setResetThesisConfirmOpen(false)}/>
  <ConfirmDialog open={regenerateConfirmOpen} title={`Regenerate ${strategyMode==='snd'?'S&D':'Structure'} Signal?`} description={`This will run a fresh ${strategyMode==='snd'?'Supply & Demand':'Market Structure'} analysis using the latest available candles and replace the current signal for this mode. Your other strategy signal and History remain unchanged.`} confirmLabel="Regenerate Signal" cancelLabel="Keep Current Signal" variant="primary" icon={<RotateCcw className="h-4 w-4 text-sky-400"/>} onConfirm={()=>{setRegenerateConfirmOpen(false);void generateSignal();}} onCancel={()=>setRegenerateConfirmOpen(false)}/>
  <ConfirmDialog open={clearSignalConfirmOpen} title="Clear Generated Signal?" description={`This will remove the current ${pair} · ${tf} ${strategyMode==='snd'?'Supply & Demand':'Market Structure'} signal from this Live Chart workspace and its saved local copy. Your other strategy signal and History remain unchanged.`} confirmLabel="Clear Signal" cancelLabel="Keep Current Signal" variant="danger" icon={<Trash2 className="h-4 w-4 text-rose-400"/>} onConfirm={()=>{setClearSignalConfirmOpen(false);setSignal(null);setGeneratedAt(null);setSignalError(null);void clearLiveChartSignal(pair,tf,strategyMode);}} onCancel={()=>setClearSignalConfirmOpen(false)}/>
 </div>;
}
