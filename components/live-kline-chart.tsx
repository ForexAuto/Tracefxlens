'use client';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {HubConnection,HubConnectionBuilder,LogLevel} from '@microsoft/signalr';
import {dispose,init} from 'klinecharts';
import type {KLineData,Period} from 'klinecharts';
const INTERVALS:Record<string,string>={'1-minute':'1m','5-minute':'5m','15-minute':'15m','30-minute':'30m','1-hour':'1h','4-hour':'4h','1-day':'1d'};
const intervalFor=(p:Period)=>INTERVALS[`${p.span}-${p.type}`]||'1h';
function normalize(raw:Record<string,unknown>):KLineData|null{
 const timestamp=typeof raw.timestamp==='number'?raw.timestamp:Date.parse(String(raw.openTime||''));
 const open=Number(raw.open),high=Number(raw.high),low=Number(raw.low),close=Number(raw.close);
 if(!Number.isFinite(timestamp)||![open,high,low,close].every(v=>Number.isFinite(v)&&v>0)||high<Math.max(open,close,low)||low>Math.min(open,close,high))return null;
 return {timestamp,open,high,low,close,volume:Number(raw.volume??raw.tickVolume??0)||0};
}
export function LiveKlineChart({symbol,timeframe,precision}:{symbol:string;timeframe:string;precision:number}){
 const host=useRef<HTMLDivElement>(null); const stops=useRef(new Map<string,()=>void>());
 const [error,setError]=useState<string|null>(null); const [status,setStatus]=useState<'connecting'|'live'|'delayed'>('connecting');
 const ticker=useMemo(()=>symbol.replace(/[^A-Z0-9]/gi,'').toUpperCase(),[symbol]);
 const period=useMemo<Period>(()=>{const cfg:Record<string,Period>={M1:{span:1,type:'minute'},M5:{span:5,type:'minute'},M15:{span:15,type:'minute'},M30:{span:30,type:'minute'},H1:{span:1,type:'hour'},H4:{span:4,type:'hour'},D1:{span:1,type:'day'}};return cfg[timeframe]||cfg.H1;},[timeframe]);
 useEffect(()=>{
  if(!host.current)return; let dead=false; setError(null);setStatus('connecting');const el=host.current;
  const chart=init(el,{locale:'en-US',timezone:'Etc/UTC',styles:{grid:{horizontal:{color:'rgba(148,163,184,.10)',style:'dashed'},vertical:{color:'rgba(148,163,184,.08)',style:'dashed'}},candle:{bar:{upColor:'#26A69A',downColor:'#EF5350',noChangeColor:'#9CA3AF',upBorderColor:'#26A69A',downBorderColor:'#EF5350',noChangeBorderColor:'#9CA3AF',upWickColor:'#26A69A',downWickColor:'#EF5350',noChangeWickColor:'#9CA3AF'},tooltip:{showRule:'follow_cross'}}}});
  if(!chart) return;
  // Keep candles compact like the user's reference: show more historical bars at once.
  chart.setBarSpace(7);
  chart.setSymbol({ticker,pricePrecision:precision,volumePrecision:0});chart.setPeriod(period);
  chart.setDataLoader({
   async getBars({symbol:s,period:p,callback}){
    try{const qs=new URLSearchParams({symbol:s.ticker,interval:intervalFor(p),limit:'500'});const res=await fetch(`/api/live-chart/ohlc?${qs}`,{cache:'no-store'});const data=await res.json();if(!res.ok)throw new Error(data.error||'Unable to load candles.');
     const bars=(Array.isArray(data.bars)?data.bars:[]).map((b:Record<string,unknown>)=>normalize(b)).filter((b:KLineData|null):b is KLineData=>b!==null);
     if(!bars.length)throw new Error('No valid candles returned for this market.');if(!dead)setStatus('live');callback(bars,{forward:false,backward:false});
    }catch(e){if(!dead){setError(e instanceof Error?e.message:'Unable to load chart history.');setStatus('delayed');}callback([],{forward:false,backward:false});}
   },
   subscribeBar({symbol:s,period:p,callback}){
    const key=`${s.ticker}:${intervalFor(p)}`,interval=intervalFor(p);let cancelled=false;let connection:HubConnection|null=null;
    const stop=()=>{cancelled=true;if(connection){connection.off('ReceiveCandle');void connection.stop();}};stops.current.set(key,stop);
    connection=new HubConnectionBuilder().withUrl('https://biquote.io/hubs/tick').withAutomaticReconnect().configureLogging(LogLevel.Error).build();
    connection.on('ReceiveCandle',(raw:Record<string,unknown>)=>{if(String(raw.symbol||'').toUpperCase()!==s.ticker.toUpperCase()||String(raw.interval||'').toLowerCase()!==interval)return;const bar=normalize(raw);if(bar){callback(bar);if(!dead)setStatus('live');}});
    connection.onreconnected(()=>{if(!cancelled)void connection?.invoke('SubscribeCandles',[s.ticker],interval);});
    void connection.start().then(()=>cancelled?connection?.stop():connection?.invoke('SubscribeCandles',[s.ticker],interval)).catch(()=>{if(!dead&&!cancelled)setStatus('delayed');});
   },
   unsubscribeBar({symbol:s,period:p}){const key=`${s.ticker}:${intervalFor(p)}`;stops.current.get(key)?.();stops.current.delete(key);}
  });
  const ro=new ResizeObserver(()=>chart.resize());ro.observe(el);
  return()=>{dead=true;ro.disconnect();stops.current.forEach(stop=>stop());stops.current.clear();dispose(el);};
 },[ticker,precision,period]);
 return <section className="relative -mx-3 w-[calc(100%+1.5rem)] min-w-0 overflow-hidden rounded-none border-y border-x-0 border-slate-800/80 bg-[#0B111D] sm:mx-0 sm:w-full sm:rounded-xl sm:border">
  <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 px-3 py-2"><div><p className="font-[family-name:var(--font-mono)] text-sm font-semibold text-slate-100">{symbol.replace('/','')}</p><p className="text-[10px] text-slate-500">UTC · Mid-price candles</p></div><span className={`flex items-center gap-1.5 text-[11px] ${status==='live'?'text-emerald-300':status==='connecting'?'text-amber-300':'text-rose-300'}`}><i className={`h-1.5 w-1.5 rounded-full ${status==='live'?'bg-emerald-400':status==='connecting'?'bg-amber-400 animate-pulse':'bg-rose-400'}`}/>{status==='live'?'Live feed':status==='connecting'?'Connecting':'Feed delayed'}</span></div>
  <div ref={host} className="h-[min(66vh,620px)] min-h-[390px] w-full sm:h-[620px]"/>
  {error&&<p role="status" className="border-t border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs text-rose-300">{error}</p>}
  <p className="border-t border-slate-800/80 px-3 py-2 text-[10px] text-slate-500">Source: BiQuote broker-aggregated mid-price candles. Historical depth is a rolling provider window, not an unlimited archive.</p>
 </section>;
}