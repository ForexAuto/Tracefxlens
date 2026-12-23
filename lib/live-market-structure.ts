export interface MarketCandle { timestamp:number; open:number; high:number; low:number; close:number; volume?:number; }
export interface StructureSwingPoint { timestamp:number; price:number; kind:'high'|'low'; }
export interface StructureFinding {
 kind:'BOS'|'CHoCH'|'Liquidity sweep'|'FVG'|'IFVG'|'BPR'|'Order Block'|'Equal highs'|'Equal lows';
 direction:'Bullish'|'Bearish'|'Neutral';
 price?:number;
 zoneHigh?:number;
 zoneLow?:number;
 startTimestamp?:number;
 mitigated?:boolean;
 zoneState?:'fresh'|'touched'|'partial'|'filled'|'invalidated';
 quality?:'tiny'|'small'|'standard'|'strong';
 gapAtr?:number;
 displacement?:number;
 structuralContext?:boolean;
 wickPrice?:number;
 detail:string;
 timestamp?:number;
}
export interface MarketStructureSnapshot {
 bias:'Bullish'|'Bearish'|'Range';
 lastPrice:number;
 lastTimestamp:number;
 swingHigh:number|null;
 swingLow:number|null;
 swingPoints:StructureSwingPoint[];
 findings:StructureFinding[];
 candleCount:number;
}
export function analyzeMarketStructure(input:MarketCandle[]):MarketStructureSnapshot|null{
 const candles=input.filter(c=>[c.timestamp,c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high)).sort((a,b)=>a.timestamp-b.timestamp).slice(-500);
 if(candles.length<12)return null;
 const pivots:StructureSwingPoint[]=[];
 for(let i=2;i<candles.length-2;i++){
  const c=candles[i],left=candles.slice(i-2,i),right=candles.slice(i+1,i+3);
  if(left.every(x=>c.high>x.high)&&right.every(x=>c.high>=x.high))pivots.push({timestamp:c.timestamp,price:c.high,kind:'high'});
  if(left.every(x=>c.low<x.low)&&right.every(x=>c.low<=x.low))pivots.push({timestamp:c.timestamp,price:c.low,kind:'low'});
 }
 const highs=pivots.filter(p=>p.kind==='high'),lows=pivots.filter(p=>p.kind==='low');
 const last=candles[candles.length-1],lastHigh=highs[highs.length-1],lastLow=lows[lows.length-1];
 const tr=candles.slice(-14).map((c,i)=>{const previous=candles[Math.max(0,candles.length-14+i-1)];return Math.max(c.high-c.low,Math.abs(c.high-previous.close),Math.abs(c.low-previous.close));});
 const atr=tr.reduce((sum,value)=>sum+value,0)/tr.length;
 const hasSwingTrend=highs.length>=2&&lows.length>=2;
 const previousBearish=hasSwingTrend&&highs[highs.length-1].price<highs[highs.length-2].price&&lows[lows.length-1].price<lows[lows.length-2].price;
 const previousBullish=hasSwingTrend&&highs[highs.length-1].price>highs[highs.length-2].price&&lows[lows.length-1].price>lows[lows.length-2].price;
 let bias:'Bullish'|'Bearish'|'Range'='Range';
 const findings:StructureFinding[]=[];
 // Process confirmed pivots and candle closes in chronological order.
 // A pivot becomes usable only after its two right-hand confirmation candles have closed.
 type BreakDirection='Bullish'|'Bearish';
 type PivotEvent={point:StructureSwingPoint;confirmIndex:number};
 const pivotEvents:PivotEvent[]=pivots.map(point=>{
  const pivotIndex=candles.findIndex(c=>c.timestamp===point.timestamp);
  return {point,confirmIndex:pivotIndex+2};
 }).filter(event=>event.confirmIndex>=2&&event.confirmIndex<candles.length)
  .sort((a,b)=>a.confirmIndex-b.confirmIndex||a.point.timestamp-b.point.timestamp);
 let pivotCursor=0;
 let activeHigh:StructureSwingPoint|null=null;
 let activeLow:StructureSwingPoint|null=null;
 let protectedHigh:StructureSwingPoint|null=null;
 let protectedLow:StructureSwingPoint|null=null;
 let structureDirection:BreakDirection|null=null;
 const consumedHighs=new Set<number>();
 const consumedLows=new Set<number>();
 const breakEvents:StructureFinding[]=[];
 const latestHighBefore=(timestamp:number)=>[...highs].reverse().find(point=>point.timestamp<timestamp)??null;
 const latestLowBefore=(timestamp:number)=>[...lows].reverse().find(point=>point.timestamp<timestamp)??null;
 for(let i=0;i<candles.length;i++){
  const candle=candles[i];
  while(pivotCursor<pivotEvents.length&&pivotEvents[pivotCursor].confirmIndex<=i){
   const point=pivotEvents[pivotCursor].point;
   if(point.kind==='high'&&(!activeHigh||point.timestamp>activeHigh.timestamp))activeHigh=point;
   if(point.kind==='low'&&(!activeLow||point.timestamp>activeLow.timestamp))activeLow=point;
   pivotCursor++;
  }
  // The pivot-confirmation candle itself cannot also trigger its own break.
  if(i===0)continue;
  const previousClose=candles[i-1].close;
  const bullishLevel:StructureSwingPoint|null=structureDirection==='Bearish'?protectedHigh:activeHigh;
  const bearishLevel:StructureSwingPoint|null=structureDirection==='Bullish'?protectedLow:activeLow;
  const bullishBreak:boolean=bullishLevel!==null&&i>=(candles.findIndex(c=>c.timestamp===bullishLevel.timestamp)+3)&&
   !consumedHighs.has(bullishLevel.timestamp)&&previousClose<=bullishLevel.price&&candle.close>bullishLevel.price;
  const bearishBreak:boolean=bearishLevel!==null&&i>=(candles.findIndex(c=>c.timestamp===bearishLevel.timestamp)+3)&&
   !consumedLows.has(bearishLevel.timestamp)&&previousClose>=bearishLevel.price&&candle.close<bearishLevel.price;
  if(!bullishBreak&&!bearishBreak)continue;
  // A single candle close can confirm at most one directional structural break.
  const direction:BreakDirection=bullishBreak?'Bullish':'Bearish';
  const broken=direction==='Bullish'?bullishLevel!:bearishLevel!;
  const kind: 'BOS'|'CHoCH'=structureDirection&&structureDirection!==direction?'CHoCH':'BOS';
  if(direction==='Bullish')consumedHighs.add(broken.timestamp);
  else consumedLows.add(broken.timestamp);
  breakEvents.push({
   kind,direction,price:broken.price,startTimestamp:broken.timestamp,timestamp:candle.timestamp,
   detail:kind==='CHoCH'
    ?'A candle closed beyond the protected swing against the established market structure.'
    :'A candle closed beyond the active swing in the direction of the established market structure.'
  });
  structureDirection=direction;
  if(direction==='Bullish'){
   protectedLow=latestLowBefore(candle.timestamp);
   protectedHigh=null;
  }else{
   protectedHigh=latestHighBefore(candle.timestamp);
   protectedLow=null;
  }
 }
 findings.push(...breakEvents);
 // Order Blocks are sourced only from confirmed structural breaks. For each break,
 // use the final opposing candle immediately before the displacement leg, then
 // retain the zone only if price has not revisited it since confirmation.
 const orderBlockFindings:StructureFinding[]=[];
 const seenOrderBlocks=new Set<string>();
 for(const event of breakEvents){
  const breakIndex=candles.findIndex(c=>c.timestamp===event.timestamp);
  if(breakIndex<2||event.price===undefined)continue;
  const originStart=Math.max(0,breakIndex-8);
  let originIndex=-1;
  for(let j=breakIndex-1;j>=originStart;j--){
   const candidate=candles[j];
   const opposing=event.direction==='Bullish'?candidate.close<candidate.open:candidate.close>candidate.open;
   if(opposing){originIndex=j;break;}
  }
  if(originIndex<0)continue;
  const origin=candles[originIndex],breakCandle=candles[breakIndex];
  const directionalMove=event.direction==='Bullish'?breakCandle.close-origin.close:origin.close-breakCandle.close;
  const body=Math.abs(breakCandle.close-breakCandle.open);
  // Require meaningful displacement as well as the already-confirmed close beyond structure.
  if(directionalMove<atr*0.8&&body<atr*0.65)continue;
  const zoneHigh=origin.high,zoneLow=origin.low;
  if(!(zoneHigh>zoneLow))continue;
  const key=event.direction+':'+origin.timestamp;
  if(seenOrderBlocks.has(key))continue;
  seenOrderBlocks.add(key);
  const revisited=candles.slice(breakIndex+1).some(c=>c.high>=zoneLow&&c.low<=zoneHigh);
  if(revisited)continue;
  orderBlockFindings.push({
   kind:'Order Block',direction:event.direction,price:(zoneHigh+zoneLow)/2,
   zoneHigh,zoneLow,startTimestamp:origin.timestamp,timestamp:breakCandle.timestamp,
   mitigated:false,zoneState:'fresh',
   detail:`Fresh ${event.direction.toLowerCase()} order block: final opposing candle before a confirmed ${event.kind} displacement; full candle range, not yet revisited.`
  });
 }
 findings.push(...orderBlockFindings);
 if(structureDirection)bias=structureDirection;
 else if(previousBullish)bias='Bullish';
 else if(previousBearish)bias='Bearish';
 const sweepCandidates:StructureFinding[]=[];
 const recentSweepStart=Math.max(0,candles.length-200);
 for(let i=recentSweepStart;i<candles.length;i++){
  const candle=candles[i];
  const interval=candles.length>1?candles[1].timestamp-candles[0].timestamp:0;
  const priorHighs=highs.filter(point=>point.timestamp<candle.timestamp&&candle.timestamp-point.timestamp<=60*interval);
  const priorLows=lows.filter(point=>point.timestamp<candle.timestamp&&candle.timestamp-point.timestamp<=60*interval);
  const highPool=priorHighs[priorHighs.length-1];
  const lowPool=priorLows[priorLows.length-1];
  if(highPool&&candle.high>highPool.price&&candle.close<highPool.price){
   const equalPool=priorHighs.filter(point=>point.timestamp<=highPool.timestamp&&Math.abs(point.price-highPool.price)<=Math.max(atr*0.12,Math.abs(candle.close)*0.00003));
   const origin=equalPool[0]||highPool;
   sweepCandidates.push({kind:'Liquidity sweep',direction:'Bearish',price:highPool.price,wickPrice:candle.high,startTimestamp:origin.timestamp,timestamp:candle.timestamp,detail:'Price swept above the prior swing-high liquidity level and closed back below it (buy-side liquidity sweep).'});
  }
  if(lowPool&&candle.low<lowPool.price&&candle.close>lowPool.price){
   const equalPool=priorLows.filter(point=>point.timestamp<=lowPool.timestamp&&Math.abs(point.price-lowPool.price)<=Math.max(atr*0.12,Math.abs(candle.close)*0.00003));
   const origin=equalPool[0]||lowPool;
   sweepCandidates.push({kind:'Liquidity sweep',direction:'Bullish',price:lowPool.price,wickPrice:candle.low,startTimestamp:origin.timestamp,timestamp:candle.timestamp,detail:'Price swept below the prior swing-low liquidity level and closed back above it (sell-side liquidity sweep).'});
  }
 }
 findings.push(...sweepCandidates);
 // FVG lifecycle: create three-candle gaps, grade them, then replay subsequent candles
 // to distinguish first touch, partial fill, full fill and close-through inversion.
 type FvgRecord={direction:'Bullish'|'Bearish';zoneHigh:number;zoneLow:number;startTimestamp:number;timestamp:number;formationIndex:number;quality:'tiny'|'small'|'standard'|'strong';gapAtr:number;displacement:number;structuralContext:boolean;state:'fresh'|'touched'|'partial'|'filled'|'invalidated';inversionIndex?:number};
 const fvgRecords:FvgRecord[]=[];
 for(let i=2;i<candles.length;i++){
  const first=candles[i-2],middle=candles[i-1],third=candles[i];
  const middleRange=Math.max(middle.high-middle.low,Number.EPSILON);
  const displacement=Math.abs(middle.close-middle.open)/middleRange;
  const nearbyBreak=breakEvents.some(event=>{const index=candles.findIndex(c=>c.timestamp===event.timestamp);return index>=i-2&&index<=i+2;});
  const localWindow=candles.slice(Math.max(0,i-13),i+1);
  const localAtrValues=localWindow.map((c,index)=>{const previous=localWindow[Math.max(0,index-1)];return Math.max(c.high-c.low,Math.abs(c.high-previous.close),Math.abs(c.low-previous.close));});
  const formationAtr=localAtrValues.reduce((sum,value)=>sum+value,0)/Math.max(1,localAtrValues.length);
  const candidates:{direction:'Bullish'|'Bearish';zoneHigh:number;zoneLow:number}[]=[];
  if(third.low>first.high)candidates.push({direction:'Bullish',zoneLow:first.high,zoneHigh:third.low});
  if(third.high<first.low)candidates.push({direction:'Bearish',zoneLow:third.high,zoneHigh:first.low});
  for(const candidate of candidates){
   const gapSize=candidate.zoneHigh-candidate.zoneLow;
   const gapAtr=formationAtr>0?gapSize/formationAtr:0;
   const quality: FvgRecord['quality']=gapAtr<0.08?'tiny':gapAtr<0.18?'small':gapAtr>=0.55&&displacement>=0.65?'strong':'standard';
   fvgRecords.push({...candidate,startTimestamp:first.timestamp,timestamp:third.timestamp,formationIndex:i,quality,gapAtr,displacement,structuralContext:nearbyBreak,state:'fresh'});
  }
 }
 const lifecycleFindings:StructureFinding[]=[];
 for(const record of fvgRecords){
  let state:FvgRecord['state']='fresh';
  let inversionIndex:number|undefined;
  for(let i=record.formationIndex+1;i<candles.length;i++){
   const candle=candles[i];
   if(record.direction==='Bullish'){
    if(candle.close<record.zoneLow){state='invalidated';inversionIndex=i;break;}
    if(candle.low<=record.zoneLow)state='filled';
    else if(candle.low<record.zoneHigh)state='partial';
    else if(candle.low<=record.zoneHigh)state='touched';
   }else{
    if(candle.close>record.zoneHigh){state='invalidated';inversionIndex=i;break;}
    if(candle.high>=record.zoneHigh)state='filled';
    else if(candle.high>record.zoneLow)state='partial';
    else if(candle.high>=record.zoneLow)state='touched';
   }
   if(state==='filled')break;
  }
  record.state=state;record.inversionIndex=inversionIndex;
  const baseDetail=`${record.direction} three-candle imbalance; ${record.quality} quality (${(record.gapAtr*100).toFixed(1)}% ATR), displacement ${Math.round(record.displacement*100)}%.`;
  if(state==='invalidated'&&inversionIndex!==undefined){
   const inverseDirection=record.direction==='Bullish'?'Bearish':'Bullish';
   // An IFVG is actionable only until price first revisits the inverted zone.
   // The close-through candle creates the inversion; only later candles can use it.
   const retestIndex=candles.findIndex((c,index)=>index>inversionIndex&&(inverseDirection==='Bearish'?c.high>=record.zoneLow:c.low<=record.zoneHigh));
   const used=retestIndex>=0;
   if(!used)lifecycleFindings.push({kind:'IFVG',direction:inverseDirection,price:(record.zoneHigh+record.zoneLow)/2,zoneHigh:record.zoneHigh,zoneLow:record.zoneLow,startTimestamp:record.startTimestamp,timestamp:candles[inversionIndex].timestamp,mitigated:false,zoneState:'fresh',quality:record.quality,gapAtr:record.gapAtr,displacement:record.displacement,structuralContext:record.structuralContext,detail:`Fresh inverse ${record.direction.toLowerCase()} FVG: price closed through the far boundary and has not yet revisited the zone.`});
  }else if(state==='fresh'){
   lifecycleFindings.push({kind:'FVG',direction:record.direction,price:(record.zoneHigh+record.zoneLow)/2,zoneHigh:record.zoneHigh,zoneLow:record.zoneLow,startTimestamp:record.startTimestamp,timestamp:record.timestamp,mitigated:false,zoneState:'fresh',quality:record.quality,gapAtr:record.gapAtr,displacement:record.displacement,structuralContext:record.structuralContext,detail:`${baseDetail} Fresh and unmitigated.`});
  }
 }
 // A BPR is the actual overlap between opposing FVG zones, not the union of both gaps.
 const bprFindings:StructureFinding[]=[];
 const bullishRecords=fvgRecords.filter(record=>record.direction==='Bullish');
 const bearishRecords=fvgRecords.filter(record=>record.direction==='Bearish');
 for(const bullish of bullishRecords){
  for(const bearish of bearishRecords){
   if(Math.abs(bullish.formationIndex-bearish.formationIndex)<1)continue;
   const zoneLow=Math.max(bullish.zoneLow,bearish.zoneLow);
   const zoneHigh=Math.min(bullish.zoneHigh,bearish.zoneHigh);
   if(zoneHigh<=zoneLow)continue;
   const laterIndex=Math.max(bullish.formationIndex,bearish.formationIndex);
   const laterCandle=candles[laterIndex];
   const used=candles.slice(laterIndex+1).some(c=>c.high>=zoneLow&&c.low<=zoneHigh);
   if(!used)bprFindings.push({kind:'BPR',direction:'Neutral',price:(zoneHigh+zoneLow)/2,zoneHigh,zoneLow,startTimestamp:Math.min(bullish.startTimestamp,bearish.startTimestamp),timestamp:laterCandle.timestamp,mitigated:false,zoneState:'fresh',quality:'standard',detail:'Fresh balanced price range formed by overlapping bullish and bearish FVGs; price has not yet revisited the overlap.'});
  }
 }
 // Tiny gaps remain in analysis, but only earn a chart annotation when displacement
 // or nearby structure provides context. Small gaps remain subdued and can be toggled.
 findings.push(...lifecycleFindings,...bprFindings);
 const compare=(items:StructureSwingPoint[],kind:'Equal highs'|'Equal lows')=>{
  const matches:StructureFinding[]=[];
  for(let j=1;j<items.length;j++){
   for(let i=j-1;i>=0&&j-i<=60;i--){
    const a=items[i],b=items[j];
    if(Math.abs(a.price-b.price)<=Math.max(atr*0.12,Math.abs(last.close)*0.00003)){
     matches.push({kind,direction:'Neutral',price:(a.price+b.price)/2,startTimestamp:a.timestamp,timestamp:b.timestamp,detail:'Two confirmed pivots are within the volatility-adjusted equality tolerance.'});
     break;
    }
   }
  }
  findings.push(...matches);
 };
 compare(highs,'Equal highs');compare(lows,'Equal lows');
 const deduplicated=findings.filter((f,i,all)=>all.findIndex(x=>x.kind===f.kind&&x.timestamp===f.timestamp&&x.price===f.price)===i);
 const windowStart=candles[Math.max(0,candles.length-200)].timestamp;
 // The panel is a rolling 200-candle event log; older context still informs
 // swing confirmation and bias, but only events formed inside this window list.
 const unique=deduplicated
  .filter(f=>f.timestamp!==undefined&&f.timestamp>=windowStart)
  .sort((a,b)=>(b.timestamp??0)-(a.timestamp??0));
 return {bias,lastPrice:last.close,lastTimestamp:last.timestamp,swingHigh:lastHigh?.price??null,swingLow:lastLow?.price??null,swingPoints:pivots.slice(-250),findings:unique,candleCount:candles.length};
}
export function formatStructurePrice(value:number,precision:number){return value.toFixed(precision);}
