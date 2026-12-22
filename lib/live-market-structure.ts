export interface MarketCandle { timestamp:number; open:number; high:number; low:number; close:number; volume?:number; }
export interface StructureSwingPoint { timestamp:number; price:number; kind:'high'|'low'; }
export interface StructureFinding {
 kind:'BOS'|'CHoCH'|'Liquidity sweep'|'FVG'|'Equal highs'|'Equal lows';
 direction:'Bullish'|'Bearish'|'Neutral';
 price?:number;
 zoneHigh?:number;
 zoneLow?:number;
 startTimestamp?:number;
 mitigated?:boolean;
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
  const bullishBreak:boolean=Boolean(bullishLevel)&&i>=(candles.findIndex(c=>c.timestamp===bullishLevel!.timestamp)+3)&&
   !consumedHighs.has(bullishLevel.timestamp)&&previousClose<=bullishLevel.price&&candle.close>bullishLevel.price;
  const bearishBreak:boolean=Boolean(bearishLevel)&&i>=(candles.findIndex(c=>c.timestamp===bearishLevel!.timestamp)+3)&&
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
 findings.push(...breakEvents.slice(-40));
 if(structureDirection)bias=structureDirection;
 else if(previousBullish)bias='Bullish';
 else if(previousBearish)bias='Bearish';
 const sweepCandidates:StructureFinding[]=[];
 const recentSweepStart=0;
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
 findings.push(...sweepCandidates.slice(-4));
 const recentStart=0;
 for(let i=Math.max(recentStart+2,2);i<candles.length;i++){
  const first=candles[i-2],third=candles[i];
  if(third.low>first.high){
   const zoneLow=first.high,zoneHigh=third.low;
   const mitigated=candles.slice(i+1).some(c=>c.low<=zoneHigh);
   findings.push({kind:'FVG',direction:'Bullish',price:(zoneHigh+zoneLow)/2,zoneHigh,zoneLow,startTimestamp:first.timestamp,timestamp:third.timestamp,mitigated,detail:mitigated?'Bullish three-candle imbalance; price has traded back into the zone.':'Active bullish three-candle imbalance; price has not yet returned to the zone.'});
  }
  if(third.high<first.low){
   const zoneHigh=first.low,zoneLow=third.high;
   const mitigated=candles.slice(i+1).some(c=>c.high>=zoneLow);
   findings.push({kind:'FVG',direction:'Bearish',price:(zoneHigh+zoneLow)/2,zoneHigh,zoneLow,startTimestamp:first.timestamp,timestamp:third.timestamp,mitigated,detail:mitigated?'Bearish three-candle imbalance; price has traded back into the zone.':'Active bearish three-candle imbalance; price has not yet returned to the zone.'});
  }
 }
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
  findings.push(...matches.slice(-30));
 };
 compare(highs,'Equal highs');compare(lows,'Equal lows');
 const deduplicated=findings.filter((f,i,all)=>all.findIndex(x=>x.kind===f.kind&&x.timestamp===f.timestamp&&x.price===f.price)===i);
 const recentBreaks=deduplicated.filter(f=>f.kind==='BOS'||f.kind==='CHoCH').slice(-40);
 const otherFindings=deduplicated.filter(f=>f.kind!=='BOS'&&f.kind!=='CHoCH').slice(-100);
 const unique=[...recentBreaks,...otherFindings].sort((a,b)=>(b.timestamp??0)-(a.timestamp??0));
 return {bias,lastPrice:last.close,lastTimestamp:last.timestamp,swingHigh:lastHigh?.price??null,swingLow:lastLow?.price??null,swingPoints:pivots.slice(-250),findings:unique,candleCount:candles.length};
}
export function formatStructurePrice(value:number,precision:number){return value.toFixed(precision);}
