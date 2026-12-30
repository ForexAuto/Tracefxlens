'use client';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Maximize2,Minimize2} from 'lucide-react';
import {HubConnection,HubConnectionBuilder,LogLevel} from '@microsoft/signalr';
import {dispose,init,registerOverlay} from 'klinecharts';
import {PairSelector} from '@/components/pair-selector';
import type {KLineData,Period} from 'klinecharts';
import type {MarketCandle,MarketStructureSnapshot} from '@/lib/live-market-structure';
type StructureOverlayMeta={label:string;color:string;fill?:string};
let structureOverlayTemplatesReady=false;
function registerStructureOverlayTemplates(){
 if(structureOverlayTemplatesReady)return;
 registerOverlay({
  name:'tracefxStructureTag',totalStep:1,lock:true,needDefaultPointFigure:false,needDefaultXAxisFigure:false,needDefaultYAxisFigure:false,
  createPointFigures:({coordinates,overlay})=>{
   if(!coordinates.length)return [];
   const point=coordinates[0],meta=(overlay.extendData||{}) as StructureOverlayMeta;
   return [
    {type:'circle',attrs:{x:point.x,y:point.y,r:3},styles:{style:'fill',color:meta.color}},
    {type:'text',attrs:{x:point.x+(meta.label==='SH'||meta.label==='SL'?0:9),y:point.y+(meta.label==='SH'?-11:meta.label==='SL'?11:0),text:meta.label,align:meta.label==='SH'||meta.label==='SL'?'center':'left',baseline:meta.label==='SH'?'bottom':meta.label==='SL'?'top':'middle'},styles:{color:meta.color,size:10,backgroundColor:'rgba(0,0,0,0)',paddingLeft:0,paddingRight:0,paddingTop:0,paddingBottom:0}}
   ];
  }
 });
 registerOverlay({
  name:'tracefxLiquiditySweepLine',totalStep:3,lock:true,needDefaultPointFigure:false,needDefaultXAxisFigure:false,needDefaultYAxisFigure:false,
  createPointFigures:({coordinates,overlay})=>{
   if(coordinates.length<2)return [];
   const meta=(overlay.extendData||{}) as StructureOverlayMeta;
   const first=coordinates[0],last=coordinates[1];
   const centerX=(first.x+last.x)/2,centerY=(first.y+last.y)/2;
   const labelWidth=meta.label?Math.max(18,meta.label.length*7+10):0;
   const halfGap=labelWidth/2;
   const leftEdge=centerX-halfGap,rightEdge=centerX+halfGap;
   const horizontal=Math.abs(last.y-first.y)<0.5;
   const lineFigures=meta.label&&horizontal&&last.x-first.x>labelWidth+12
    ?[
      {type:'line' as const,attrs:{coordinates:[first,{x:leftEdge,y:centerY}]},styles:{color:meta.color,size:1.5,style:'dashed' as const}},
      {type:'line' as const,attrs:{coordinates:[{x:rightEdge,y:centerY},last]},styles:{color:meta.color,size:1.5,style:'dashed' as const}}
     ]
    :[{type:'line' as const,attrs:{coordinates},styles:{color:meta.color,size:1.5,style:'dashed' as const}}];
   return [
    ...lineFigures,
    ...(meta.label?[{type:'text' as const,attrs:{x:centerX,y:centerY,text:meta.label,align:'center' as const,baseline:'middle' as const},styles:{color:meta.color,size:10,backgroundColor:'rgba(0,0,0,0)',paddingLeft:0,paddingRight:0,paddingTop:0,paddingBottom:0}}]:[])
   ];
  }
 });
 registerOverlay({
  name:'tracefxFvgZone',totalStep:2,lock:true,needDefaultPointFigure:false,needDefaultXAxisFigure:false,needDefaultYAxisFigure:false,
  createPointFigures:({coordinates,overlay})=>{
   if(coordinates.length<2)return [];
   const a=coordinates[0],b=coordinates[1],meta=(overlay.extendData||{}) as StructureOverlayMeta;
   return [{type:'rect',attrs:{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.max(1,Math.abs(b.x-a.x)),height:Math.max(1,Math.abs(b.y-a.y))},styles:{style:'fill',color:meta.fill||'rgba(56,189,248,.10)',borderStyle:'dashed',borderColor:meta.color,borderSize:1}}];
  }
 });
 structureOverlayTemplatesReady=true;
}
const INTERVALS:Record<string,string>={'1-minute':'1m','5-minute':'5m','15-minute':'15m','30-minute':'30m','1-hour':'1h','4-hour':'4h','1-day':'1d'};
const intervalFor=(p:Period)=>INTERVALS[`${p.span}-${p.type}`]||'1h';
const BIQUOTE_OHLC_LIMITS:Record<string,number>={'1m':300,'5m':288,'15m':192,'30m':192,'1h':168,'4h':180,'1d':500};
function normalize(raw:Record<string,unknown>):KLineData|null{
 const timestamp=typeof raw.timestamp==='number'?raw.timestamp:Date.parse(String(raw.openTime||''));
 const open=Number(raw.open),high=Number(raw.high),low=Number(raw.low),close=Number(raw.close);
 if(!Number.isFinite(timestamp)||![open,high,low,close].every(v=>Number.isFinite(v)&&v>0)||high<Math.max(open,close,low)||low>Math.min(open,close,high))return null;
 return {timestamp,open,high,low,close,volume:Number(raw.volume??raw.tickVolume??0)||0};
}
function parseMarketTimestamp(value:unknown):number|null{
 if(typeof value==='number'&&Number.isFinite(value)&&value>0)return value<1e12?value*1000:value;
 if(typeof value==='string'&&value.trim()){
  const numeric=Number(value);if(Number.isFinite(numeric)&&numeric>0)return numeric<1e12?numeric*1000:numeric;
  const parsed=Date.parse(value);if(Number.isFinite(parsed))return parsed;
 }
 return null;
}
function LiveKlineChartInner({symbol,timeframe,precision,onPairChange,onTimeframeChange,onBarsChange,structure,structureOverlayKey,initialBars}:{symbol:string;timeframe:string;precision:number;initialBars:MarketCandle[];onPairChange:(symbol:string)=>void;onTimeframeChange:(timeframe:string)=>void;onBarsChange:(bars:MarketCandle[])=>void;structure:MarketStructureSnapshot|null;structureOverlayKey:string}){
 const host=useRef<HTMLDivElement>(null); const terminalRef=useRef<HTMLElement>(null); const stops=useRef(new Map<string,()=>void>()); const chartRef=useRef<ReturnType<typeof init>|null>(null);
 const [fallbackFullscreen,setFallbackFullscreen]=useState(false); const isFullscreen=fallbackFullscreen;
 const toggleFullscreen=()=>setFallbackFullscreen(value=>!value);
 const [error,setError]=useState<string|null>(null); const [candlesLoading,setCandlesLoading]=useState(initialBars.length<12); const [status,setStatus]=useState<'connecting'|'live'|'delayed'>('connecting'); const [structureVisible,setStructureVisible]=useState(true); const [layerMenuOpen,setLayerMenuOpen]=useState(false); const [layers,setLayers]=useState({swings:false,breaks:true,sweeps:false,fvgs:true,tinyFvgs:false,bprs:false,orderBlocks:true,liquidity:false});
 useEffect(()=>{const rafId=window.requestAnimationFrame(()=>chartRef.current?.resize());if(!fallbackFullscreen)return()=>window.cancelAnimationFrame(rafId);const previous=document.body.style.overflow;document.body.style.overflow='hidden';const onKeyDown=(event:KeyboardEvent)=>{if(event.key==='Escape')setFallbackFullscreen(false);};window.addEventListener('keydown',onKeyDown);return()=>{window.cancelAnimationFrame(rafId);document.body.style.overflow=previous;window.removeEventListener('keydown',onKeyDown);};},[fallbackFullscreen]);
 useEffect(()=>{try{const raw=window.localStorage.getItem('tracefx-live-chart-overlay-prefs-v4');if(!raw)return;const saved=JSON.parse(raw) as {structureVisible?:boolean;layers?:Partial<typeof layers>};if(typeof saved.structureVisible==='boolean')setStructureVisible(saved.structureVisible);if(saved.layers)setLayers(current=>({...current,...saved.layers,bprs:false}));}catch{/* Ignore invalid overlay preferences. */}},[]);
 useEffect(()=>{try{window.localStorage.setItem('tracefx-live-chart-overlay-prefs-v4',JSON.stringify({structureVisible,layers}));}catch{/* Chart remains usable when storage is unavailable. */}},[structureVisible,layers]);
 const ticker=useMemo(()=>symbol.replace(/[^A-Z0-9]/gi,'').toUpperCase(),[symbol]);
 const period=useMemo<Period>(()=>{const cfg:Record<string,Period>={M1:{span:1,type:'minute'},M5:{span:5,type:'minute'},M15:{span:15,type:'minute'},M30:{span:30,type:'minute'},H1:{span:1,type:'hour'},H4:{span:4,type:'hour'},D1:{span:1,type:'day'}};return cfg[timeframe]||cfg.H1;},[timeframe]);
 const structureRef=useRef(structure);structureRef.current=structure;
 const initialBarsRef=useRef(initialBars);initialBarsRef.current=initialBars;
 const onBarsChangeRef=useRef(onBarsChange);onBarsChangeRef.current=onBarsChange;
 const overlaySignaturesRef=useRef(new Map<string,string>());

 useEffect(()=>{
  if(!host.current)return; let dead=false; const loaderAbort=new AbortController(); const seededBars=initialBarsRef.current; setError(null);setCandlesLoading(seededBars.length<12);setStatus('connecting');const el=host.current;
  const monoFont='ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  const yAxisWidth=/BTC|ETH|US30|NAS|SPX|XAU|XAG/.test(ticker)||precision<=2?88:Math.max(76,52+precision*7);
  const requestedBeforeCursors=new Set<number>();
  registerStructureOverlayTemplates(); const chart=init(el,{locale:'en-US',timezone:'Etc/UTC',styles:{grid:{horizontal:{color:'rgba(148,163,184,.10)',style:'dashed'},vertical:{color:'rgba(148,163,184,.08)',style:'dashed'}},yAxis:{size:yAxisWidth,tickText:{family:monoFont,size:11,color:'rgba(148,163,184,0.85)'}},crosshair:{horizontal:{text:{family:monoFont,size:11}}},candle:{bar:{upColor:'#26A69A',downColor:'#EF5350',noChangeColor:'#9CA3AF',upBorderColor:'#26A69A',downBorderColor:'#EF5350',noChangeBorderColor:'#9CA3AF',upWickColor:'#26A69A',downWickColor:'#EF5350',noChangeWickColor:'#9CA3AF'},priceMark:{last:{text:{family:monoFont,size:11}}},tooltip:{showRule:'follow_cross'}}}});
  if(!chart) return; chartRef.current=chart;overlaySignaturesRef.current.clear();
  // Keep candles compact like the user's reference: show more historical bars at once.
  chart.setBarSpace(7);
  chart.setLeftMinVisibleBarCount(12);
  chart.setRightMinVisibleBarCount(5);
  chart.setSymbol({ticker,pricePrecision:precision,volumePrecision:0});chart.setPeriod(period);
  let analysisBars:MarketCandle[]=seededBars.slice();
  let dataUpdateCallback:((bar:KLineData)=>void)|null=null;
  let pendingLatest:KLineData|null=null;
  let historyReady=false;
  chart.setDataLoader({
   async getBars({type,timestamp,symbol:s,period:p,callback}){
    const isInitial=type==='init';
    if(dead)return;
    if(type==='forward'&&timestamp!==null&&timestamp!==undefined){
     if(requestedBeforeCursors.has(timestamp)){callback([],{forward:false,backward:false});return;}
     requestedBeforeCursors.add(timestamp);
    }
    if(isInitial)setCandlesLoading(true);
    try{
     const interval=intervalFor(p);
     const qs=new URLSearchParams({symbol:s.ticker,interval,limit:String(BIQUOTE_OHLC_LIMITS[interval]||168)});
     if(type==='forward'&&timestamp!==null&&timestamp!==undefined)qs.set('before',String(timestamp));
     if(type==='backward'&&timestamp!==null&&timestamp!==undefined)qs.set('after',String(timestamp));
     const res=await fetch(`/api/live-chart/ohlc?${qs}`,{cache:'no-store',signal:loaderAbort.signal});
     const data=await res.json();
     if(dead||loaderAbort.signal.aborted)return;
     if(!res.ok)throw new Error(data.error||'Unable to load candles.');
     const bars=(Array.isArray(data.bars)?data.bars:[]).map((b:Record<string,unknown>)=>normalize(b)).filter((b:KLineData|null):b is KLineData=>b!==null);
     const existing=isInitial?seededBars:analysisBars;
     const existingTimestamps=new Set(existing.map(b=>b.timestamp));
     const merged=new Map<number,MarketCandle>();
     for(const b of existing)merged.set(b.timestamp,{timestamp:b.timestamp,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume});
     for(const b of bars)merged.set(b.timestamp,{timestamp:b.timestamp,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume});
     if(isInitial&&pendingLatest){const live=pendingLatest;const newestTimestamp=Math.max(0,...merged.keys());if(live.timestamp>=newestTimestamp)merged.set(live.timestamp,{timestamp:live.timestamp,open:live.open,high:live.high,low:live.low,close:live.close,volume:live.volume});else pendingLatest=null;}
     const all=Array.from(merged.values()).sort((a,b)=>a.timestamp-b.timestamp);
     analysisBars=all;
     // Historical pagination belongs to the chart's own data store. Do not
     // push the full history into React on every scroll page: that would
     // recalculate market structure and refresh overlays during navigation.
     // React only needs the initial snapshot and subsequent live-candle advances.
     if(isInitial&&!dead)onBarsChangeRef.current([...all]);
     const pageMap=new Map<number,KLineData>();
     if(!isInitial){
      for(const b of bars){
       if(existingTimestamps.has(b.timestamp))continue;
       if(type==='forward'&&b.timestamp<(timestamp??Infinity))pageMap.set(b.timestamp,b);
       if(type==='backward'&&b.timestamp>(timestamp??-Infinity))pageMap.set(b.timestamp,b);
      }
     }
     const pageBars=isInitial?all:Array.from(pageMap.values()).sort((a,b)=>a.timestamp-b.timestamp);
     if(isInitial&&all.length===0)throw new Error('No valid candles returned for this market.');
     if(dead||loaderAbort.signal.aborted)return;
     callback(pageBars.map((b)=>({timestamp:b.timestamp,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume??0})),{
      forward:type==='backward'?false:Boolean(data.more?.forward)&&(isInitial||pageBars.length>0),
      backward:type==='forward'?false:Boolean(data.more?.backward)&&(isInitial||pageBars.length>0),
     });
     if(isInitial){historyReady=true;if(pendingLatest){const latestTimestamp=analysisBars[analysisBars.length-1]?.timestamp??0;if(pendingLatest.timestamp>=latestTimestamp&&dataUpdateCallback)dataUpdateCallback(pendingLatest);pendingLatest=null;}}
     if(isInitial&&!dead)setCandlesLoading(false);
    }catch(e){
     if(dead||loaderAbort.signal.aborted)return;
     if(type==='forward'&&timestamp!==null&&timestamp!==undefined)requestedBeforeCursors.delete(timestamp);
     if(isInitial){setError(e instanceof Error?e.message:'Unable to load chart history.');setStatus('delayed');setCandlesLoading(false);}
     callback([],{forward:false,backward:false});
    }
   },
   subscribeBar({symbol:s,period:p,callback}){
    const key=s.ticker+':'+intervalFor(p),interval=intervalFor(p);
    let cancelled=false,connection:HubConnection|null=null,retryTimer:ReturnType<typeof setTimeout>|null=null;
    let retryDelay=1500,connecting=false,currentBar:KLineData|null=analysisBars.length?{...analysisBars[analysisBars.length-1]}:null,polling=false,quoteFailures=0,lastFreshSignalRAt=0,lastSignalRTickTimestamp=0;
    dataUpdateCallback=callback;if(pendingLatest&&historyReady){const latestTimestamp=analysisBars[analysisBars.length-1]?.timestamp??0;if(pendingLatest.timestamp>=latestTimestamp)callback(pendingLatest);pendingLatest=null;}
    const publish=(bar:KLineData)=>{
     if(dead||cancelled)return;
     const item={timestamp:bar.timestamp,open:bar.open,high:bar.high,low:bar.low,close:bar.close,volume:bar.volume};
     if(!historyReady){if(!pendingLatest||item.timestamp>=pendingLatest.timestamp)pendingLatest=bar;return;}
     const previousLatest=analysisBars.length?analysisBars[analysisBars.length-1].timestamp:0;
     if(previousLatest&&item.timestamp<previousLatest)return;
     const isNewCandle=item.timestamp>previousLatest;
     if(!isNewCandle&&analysisBars.length){analysisBars[analysisBars.length-1]=item;}
     else analysisBars.push(item);
     if(!dead&&isNewCandle)onBarsChangeRef.current([...analysisBars]);
     callback(bar);
    };
    const pollQuote=async()=>{if(dead||cancelled||polling||Date.now()-lastFreshSignalRAt<10000)return;polling=true;const requestStartedAt=Date.now();try{const response=await fetch(`/api/live-chart/quote?symbol=${encodeURIComponent(s.ticker)}`,{cache:'no-store',signal:loaderAbort.signal});if(dead||cancelled||loaderAbort.signal.aborted)return;if(!response.ok)throw new Error('Quote request failed');const tick=await response.json();const mid=Number(tick.mid??(Number.isFinite(Number(tick.bid))&&Number.isFinite(Number(tick.ask))?(Number(tick.bid)+Number(tick.ask))/2:NaN));const timestamp=parseMarketTimestamp(tick.timestamp);const ageSeconds=Number(tick.quoteAgeSeconds);const stale=tick.stale===true||timestamp===null||!Number.isFinite(ageSeconds)||ageSeconds>15||(timestamp!==null&&(Date.now()-timestamp>15000||timestamp-Date.now()>60000))||lastFreshSignalRAt>requestStartedAt;if(!Number.isFinite(mid)||mid<=0||timestamp===null||stale)throw new Error('BiQuote fallback quote is stale or has no trustworthy timestamp');const barTime=Math.floor(timestamp/bucket)*bucket;if(!currentBar||barTime>currentBar.timestamp)currentBar={timestamp:barTime,open:mid,high:mid,low:mid,close:mid,volume:0};else if(barTime===currentBar.timestamp)currentBar={...currentBar,high:Math.max(currentBar.high,mid),low:Math.min(currentBar.low,mid),close:mid};if(currentBar&&barTime>=currentBar.timestamp)publish({...currentBar});quoteFailures=0;if(!dead&&!cancelled)setStatus('live');}catch{if(dead||cancelled||loaderAbort.signal.aborted)return;quoteFailures++;if(quoteFailures>=1&&!dead&&Date.now()-lastFreshSignalRAt>=10000)setStatus('delayed');}finally{polling=false;}};
    const pollTimer=setInterval(()=>{void pollQuote();},5000);void pollQuote();
    const duration:Record<string,number>={'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000};
    const bucket=duration[interval]||3600000;
    const clearRetry=()=>{if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}};
    const stop=()=>{cancelled=true;if(dataUpdateCallback===callback)dataUpdateCallback=null;clearRetry();clearInterval(pollTimer);if(connection){connection.off('ReceiveTick');connection.off('ReceiveCandle');void connection.stop();}connection=null;};
    stops.current.set(key,stop);
    const scheduleRetry=()=>{if(cancelled||dead)return;if(!dead)setStatus('delayed');clearRetry();retryTimer=setTimeout(()=>{retryTimer=null;void connect();},retryDelay);retryDelay=Math.min(30000,Math.round(retryDelay*1.7));};
    const subscribe=async(conn:HubConnection)=>{await conn.invoke('Subscribe',[s.ticker]);await conn.invoke('SubscribeCandles',[s.ticker],interval);retryDelay=1500;if(!dead&&!cancelled)setStatus('connecting');};
    const connect=async()=>{
     if(cancelled||dead||connecting)return;connecting=true;
     try{
      const conn=new HubConnectionBuilder().withUrl('https://biquote.io/hubs/tick').withAutomaticReconnect([0,2000,5000,10000,20000,30000]).configureLogging(LogLevel.Error).build();
      connection=conn;
      conn.on('ReceiveTick',(tick:Record<string,unknown>)=>{
       if(dead||cancelled)return;
       if(String(tick.symbol||'').toUpperCase()!==s.ticker.toUpperCase())return;
       const bid=Number(tick.bid),ask=Number(tick.ask),mid=Number(tick.mid??(Number.isFinite(bid)&&Number.isFinite(ask)?(bid+ask)/2:NaN));
       const receivedAt=Date.now(),providerTimestamp=parseMarketTimestamp(tick.timestamp??tick.time),timestamp=providerTimestamp??receivedAt;
       if(!Number.isFinite(mid)||mid<=0)return;if(providerTimestamp!==null&&(receivedAt-providerTimestamp>30000||providerTimestamp-receivedAt>60000)){if(!dead)setStatus('delayed');return;}const barTime=Math.floor(timestamp/bucket)*bucket;if(currentBar&&barTime<currentBar.timestamp)return;if(providerTimestamp!==null&&providerTimestamp<lastSignalRTickTimestamp)return;if(providerTimestamp!==null)lastSignalRTickTimestamp=providerTimestamp;lastFreshSignalRAt=receivedAt;quoteFailures=0;
       if(!currentBar||barTime>currentBar.timestamp)currentBar={timestamp:barTime,open:mid,high:mid,low:mid,close:mid,volume:0};
       else if(barTime===currentBar.timestamp)currentBar={...currentBar,high:Math.max(currentBar.high,mid),low:Math.min(currentBar.low,mid),close:mid};else return;
       publish({...currentBar});if(!dead)setStatus('live');
      });
      conn.on('ReceiveCandle',(raw:Record<string,unknown>)=>{if(dead||cancelled)return;if(String(raw.symbol||'').toUpperCase()!==s.ticker.toUpperCase()||String(raw.interval||'').toLowerCase()!==interval)return;const bar=normalize(raw);if(!bar||(currentBar&&bar.timestamp<currentBar.timestamp))return;if(currentBar&&bar.timestamp===currentBar.timestamp){currentBar={timestamp:bar.timestamp,open:currentBar.open,high:Math.max(currentBar.high,bar.high),low:Math.min(currentBar.low,bar.low),close:bar.close,volume:Math.max(Number(currentBar.volume??0),Number(bar.volume??0))};}else currentBar=bar;lastFreshSignalRAt=Date.now();quoteFailures=0;publish({...currentBar});if(!dead)setStatus('live');});
      conn.onreconnecting(()=>{if(!dead&&!cancelled&&quoteFailures>=3)setStatus('delayed');});
      conn.onreconnected(async()=>{if(cancelled||dead)return;if(!dead)setStatus('connecting');try{await subscribe(conn);}catch{scheduleRetry();}});
      conn.onclose(()=>{if(!cancelled&&!dead){if(!dead&&quoteFailures>=3)setStatus('delayed');scheduleRetry();}});
      await conn.start();if(cancelled||dead){await conn.stop();return;}await subscribe(conn);
     }catch{scheduleRetry();}finally{connecting=false;}
    };
    void connect();
   },
   unsubscribeBar({symbol:s,period:p}){const key=`${s.ticker}:${intervalFor(p)}`;stops.current.get(key)?.();stops.current.delete(key);}
  });
  return()=>{dead=true;loaderAbort.abort();stops.current.forEach(stop=>stop());stops.current.clear();chartRef.current=null;overlaySignaturesRef.current.clear();dispose(el);};
 },[ticker,precision,period]);
 useEffect(()=>{
  const rafId=window.requestAnimationFrame(()=>{
   const chart=chartRef.current;if(!chart)return;
   const previous=overlaySignaturesRef.current;
   const next=new Map<string,string>();
   const upsertOverlay=(config:any)=>{
    const id=config.id;if(!id)return;
    const signature=JSON.stringify(config);next.set(id,signature);
    if(previous.get(id)===signature)return;
    if(previous.has(id))chart.overrideOverlay(config as any);
    else chart.createOverlay(config as any);
   };
   const currentStructure=structureRef.current;
   if(!structureVisible||!currentStructure){previous.forEach((_signature,id)=>chart.removeOverlay({id}));overlaySignaturesRef.current.clear();return;}
   const groupId='tracefx-market-structure';
   const findingKey=(finding:typeof currentStructure.findings[number])=>`${finding.kind}-${finding.timestamp??0}-${finding.startTimestamp??0}-${finding.price??0}`.replace(/[^a-zA-Z0-9_-]/g,'_');
   const addTag=(id:string,timestamp:number,value:number,label:string,color:string)=>{
    upsertOverlay({name:'tracefxStructureTag',id,groupId,lock:true,points:[{timestamp,value}],extendData:{label,color}});
   };
   if(layers.swings){
    currentStructure.swingPoints.forEach((point)=>addTag('tracefx-swing-'+point.kind+'-'+point.timestamp,point.timestamp,point.price,point.kind==='high'?'SH':'SL',point.kind==='high'?'#F59E0B':'#38BDF8'));
   }
   currentStructure.findings.forEach((finding)=>{
    if((finding.kind==='BOS'||finding.kind==='CHoCH')&&layers.breaks&&finding.price!==undefined&&finding.timestamp&&finding.startTimestamp!==undefined){
     const color=finding.direction==='Bullish'?'#34D399':'#FB7185';
     upsertOverlay({name:'tracefxLiquiditySweepLine',id:'tracefx-break-line-'+findingKey(finding),groupId,lock:true,points:[{timestamp:finding.startTimestamp,value:finding.price},{timestamp:finding.timestamp,value:finding.price}],extendData:{color,label:finding.kind}});
    }
    if(finding.kind==='Liquidity sweep'&&layers.sweeps&&finding.price!==undefined&&finding.timestamp&&finding.startTimestamp!==undefined&&finding.wickPrice!==undefined){
     const color=finding.direction==='Bullish'?'#34D399':'#FB7185';
     const id='tracefx-sweep-'+findingKey(finding);
     upsertOverlay({name:'tracefxLiquiditySweepLine',id:id+'-pool',groupId,lock:true,points:[{timestamp:finding.startTimestamp,value:finding.price},{timestamp:finding.timestamp,value:finding.price}],extendData:{color,label:finding.direction==='Bullish'?'SSL':'BSL'}});
     upsertOverlay({name:'tracefxLiquiditySweepLine',id:id+'-wick',groupId,lock:true,points:[{timestamp:finding.timestamp,value:finding.price},{timestamp:finding.timestamp,value:finding.wickPrice}],extendData:{color}});
    }
    if((finding.kind==='Equal highs'||finding.kind==='Equal lows')&&layers.liquidity&&finding.price!==undefined&&finding.timestamp&&finding.startTimestamp!==undefined){
     const color=finding.kind==='Equal highs'?'#FBBF24':'#60A5FA';
     upsertOverlay({name:'tracefxLiquiditySweepLine',id:'tracefx-equal-line-'+findingKey(finding),groupId,lock:true,points:[{timestamp:finding.startTimestamp,value:finding.price},{timestamp:finding.timestamp,value:finding.price}],extendData:{color,label:finding.kind==='Equal highs'?'EQH':'EQL'}});
    }
    if((finding.kind==='FVG'||finding.kind==='IFVG')&&layers.fvgs&&finding.zoneState==='fresh'&&!finding.mitigated&&finding.zoneHigh!==undefined&&finding.zoneLow!==undefined&&finding.startTimestamp!==undefined&&finding.timestamp!==undefined&&!(finding.quality==='tiny'&&(finding.displacement??0)<0.72&&!finding.structuralContext&&!layers.tinyFvgs)){
     const inverse=finding.kind==='IFVG';
     const color=inverse?'rgba(250,204,21,.48)':finding.direction==='Bullish'?'rgba(52,211,153,.42)':'rgba(251,113,133,.42)';
     const fill=inverse?'rgba(250,204,21,.12)':finding.direction==='Bullish'?'rgba(52,211,153,.10)':'rgba(251,113,133,.10)';
     upsertOverlay({name:'tracefxFvgZone',id:'tracefx-fvg-'+findingKey(finding),groupId,lock:true,points:[{timestamp:finding.startTimestamp,value:finding.zoneHigh},{timestamp:currentStructure.lastTimestamp,value:finding.zoneLow}],extendData:{color,fill}});
     addTag('tracefx-fvg-tag-'+findingKey(finding),finding.timestamp,finding.price??(finding.zoneHigh+finding.zoneLow)/2,inverse?'IFVG':'FVG',inverse?'#FACC15':finding.direction==='Bullish'?'#34D399':'#FB7185');
    }
    if(finding.kind==='Order Block'&&layers.orderBlocks&&finding.zoneState==='fresh'&&!finding.mitigated&&finding.zoneHigh!==undefined&&finding.zoneLow!==undefined&&finding.startTimestamp!==undefined&&finding.timestamp!==undefined){
     const bullish=finding.direction==='Bullish';
     const color=bullish?'rgba(52,211,153,.58)':'rgba(251,113,133,.58)';
     const fill=bullish?'rgba(52,211,153,.14)':'rgba(251,113,133,.14)';
     upsertOverlay({name:'tracefxFvgZone',id:'tracefx-order-block-'+findingKey(finding),groupId,lock:true,points:[{timestamp:finding.startTimestamp,value:finding.zoneHigh},{timestamp:currentStructure.lastTimestamp,value:finding.zoneLow}],extendData:{color,fill}});
     addTag('tracefx-order-block-tag-'+findingKey(finding),finding.timestamp,finding.price??(finding.zoneHigh+finding.zoneLow)/2,'OB',bullish?'#34D399':'#FB7185');
    }
    if(finding.kind==='BPR'&&layers.bprs&&finding.zoneState==='fresh'&&!finding.mitigated&&finding.zoneHigh!==undefined&&finding.zoneLow!==undefined&&finding.startTimestamp!==undefined&&finding.timestamp!==undefined){
     upsertOverlay({name:'tracefxFvgZone',id:'tracefx-bpr-'+findingKey(finding),groupId,lock:true,points:[{timestamp:finding.startTimestamp,value:finding.zoneHigh},{timestamp:currentStructure.lastTimestamp,value:finding.zoneLow}],extendData:{color:'rgba(167,139,250,.55)',fill:'rgba(167,139,250,.13)'}});
     addTag('tracefx-bpr-tag-'+findingKey(finding),finding.timestamp,finding.price??(finding.zoneHigh+finding.zoneLow)/2,'BPR','#C4B5FD');
    }
   });
   previous.forEach((_signature,id)=>{if(!next.has(id))chart.removeOverlay({id});});
   overlaySignaturesRef.current=next;
  });
  return()=>window.cancelAnimationFrame(rafId);
 },[ticker,precision,period,structureOverlayKey,structureVisible,layers]);
 return <section ref={terminalRef} className={`${isFullscreen?'fixed inset-0 z-[100] flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden rounded-none border-0':'relative isolate -mx-3 w-[calc(100%+1.5rem)] min-w-0 overflow-hidden rounded-none border-y border-x-0 border-slate-800/80 sm:mx-0 sm:w-full sm:rounded-xl sm:border'} bg-[#0B111D]`}>
  <div className="relative flex min-h-[58px] items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2"><div className="min-w-0"><PairSelector compact value={symbol} onChange={onPairChange}/></div><div className="flex min-w-0 items-center gap-2"><div className="flex min-w-0 items-center gap-0.5 overflow-x-auto scrollbar-none">{['M1','M5','M15','M30','H1','H4','D1'].map(item=><button key={item} type="button" onClick={()=>onTimeframeChange(item)} aria-pressed={timeframe===item} className={`shrink-0 rounded-md px-1.5 py-2 font-[family-name:var(--font-mono)] text-[11px] font-semibold transition-colors ${timeframe===item?'bg-sky-500/15 text-sky-300':'text-slate-500 hover:bg-slate-800 hover:text-slate-200'}`}>{item}</button>)}</div><button type="button" onClick={()=>setStructureVisible(v=>!v)} aria-pressed={structureVisible} className={`shrink-0 rounded-md px-2 py-1.5 text-[10px] font-semibold transition-colors ${structureVisible?'bg-sky-500/15 text-sky-300':'text-slate-500 hover:bg-slate-800'}`}>Structure</button><div className="relative shrink-0"><button type="button" onClick={()=>setLayerMenuOpen(v=>!v)} aria-expanded={layerMenuOpen} aria-label="Structure overlay settings" className="rounded-md border border-slate-800 px-2 py-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"><span className="text-[10px]">Layers</span></button>{layerMenuOpen&&<div className="absolute right-0 top-full z-30 mt-2 w-44 rounded-lg border border-slate-700 bg-[#101827] p-2 shadow-xl">{([{key:'swings',label:'Swing highs / lows'},{key:'breaks',label:'BOS / CHoCH'},{key:'sweeps',label:'Liquidity sweeps'},{key:'fvgs',label:'FVGs and IFVGs'},{key:'tinyFvgs',label:'Show tiny FVGs'},{key:'bprs',label:'Balanced price ranges'},{key:'orderBlocks',label:'Order Blocks'},{key:'liquidity',label:'Equal highs / lows'}] as const).map(item=><label key={item.key} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-[11px] text-slate-300 hover:bg-slate-800"><input type="checkbox" checked={layers[item.key]} onChange={e=>setLayers(current=>({...current,[item.key]:e.target.checked}))} className="accent-sky-400"/>{item.label}</label>)}</div>}</div><button type="button" onClick={()=>void toggleFullscreen()} aria-label={isFullscreen?'Exit full screen chart':'Open chart in full screen'} title={isFullscreen?'Exit full screen':'Full screen'} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400">{isFullscreen?<Minimize2 className="h-4 w-4"/>:<Maximize2 className="h-4 w-4"/>}</button></div></div>
  <div className={isFullscreen?'relative min-h-0 w-full flex-1 [contain:layout_paint_style]':'relative h-[min(66svh,620px)] min-h-[390px] w-full [contain:layout_paint_style] sm:h-[620px]'}>
   <div ref={host} className="h-full min-h-0 w-full transform-gpu [contain:layout_paint_style]"/>
   {candlesLoading&&<div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[#0B111D]/85" role="status" aria-live="polite">
    <div className="flex flex-col items-center gap-3">
     <span className="relative flex h-9 w-9 items-center justify-center">
      <span className="absolute inset-0 animate-ping rounded-full bg-sky-400/20"/>
      <span className="absolute inset-1 rounded-full border border-sky-400/35"/>
      <span className="h-2 w-2 animate-pulse rounded-full bg-sky-300 shadow-[0_0_16px_rgba(56,189,248,0.9)]"/>
     </span>
     <span className="font-[family-name:var(--font-display)] text-lg font-bold tracking-tight text-slate-100 sm:text-xl">TRACEFX <span className="text-cyan-300">LENS</span></span>
    </div>
   </div>}
  </div>
  {error&&<p role="status" className="border-t border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs text-rose-300">{error}</p>}
 </section>;
}
export const LiveKlineChart=React.memo(LiveKlineChartInner,(previous,next)=>previous.symbol===next.symbol&&previous.timeframe===next.timeframe&&previous.precision===next.precision&&previous.structureOverlayKey===next.structureOverlayKey&&previous.onPairChange===next.onPairChange&&previous.onTimeframeChange===next.onTimeframeChange&&previous.onBarsChange===next.onBarsChange);
