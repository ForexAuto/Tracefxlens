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
 const candles=input.filter(c=>[c.timestamp,c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high)).slice(-160);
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
 if(lastHigh&&last.close>lastHigh.price){
  const kind=previousBearish?'CHoCH':'BOS';bias='Bullish';
  findings.push({kind,direction:'Bullish',price:lastHigh.price,startTimestamp:lastHigh.timestamp,timestamp:last.timestamp,detail:kind==='CHoCH'?'Price closed above the latest confirmed swing high against the preceding lower-high/lower-low sequence.':'Latest close broke above the most recently confirmed swing high.'});
 }else if(lastLow&&last.close<lastLow.price){
  const kind=previousBullish?'CHoCH':'BOS';bias='Bearish';
  findings.push({kind,direction:'Bearish',price:lastLow.price,startTimestamp:lastLow.timestamp,timestamp:last.timestamp,detail:kind==='CHoCH'?'Price closed below the latest confirmed swing low against the preceding higher-high/higher-low sequence.':'Latest close broke below the most recently confirmed swing low.'});
 }else if(previousBullish)bias='Bullish';else if(previousBearish)bias='Bearish';
 const sweepCandidates:StructureFinding[]=[];
 const recentSweepStart=Math.max(0,candles.length-24);
 for(let i=recentSweepStart;i<candles.length;i++){
  const candle=candles[i];
  const priorHighs=highs.filter(point=>point.timestamp<candle.timestamp&&candle.timestamp-point.timestamp<=60*(candles.length>1?(candles[1].timestamp-candles[0].timestamp):0));
  const priorLows=lows.filter(point=>point.timestamp<candle.timestamp&&candle.timestamp-point.timestamp<=60*(candles.length>1?(candles[1].timestamp-candles[0].timestamp):0));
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
 const recentStart=Math.max(0,candles.length-60);
 for(let i=Math.max(recentStart+2,candles.length-24);i<candles.length;i++){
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
  if(items.length<2)return;const a=items[items.length-2],b=items[items.length-1];
  if(Math.abs(a.price-b.price)<=Math.max(atr*0.12,Math.abs(last.close)*0.00003))findings.push({kind,direction:'Neutral',price:(a.price+b.price)/2,startTimestamp:a.timestamp,timestamp:b.timestamp,detail:'Two confirmed pivots are within the volatility-adjusted equality tolerance.'});
 };
 compare(highs,'Equal highs');compare(lows,'Equal lows');
 const unique=findings.filter((f,i,all)=>all.findIndex(x=>x.kind===f.kind&&x.timestamp===f.timestamp&&x.price===f.price)===i).slice(-12).reverse();
 return {bias,lastPrice:last.close,lastTimestamp:last.timestamp,swingHigh:lastHigh?.price??null,swingLow:lastLow?.price??null,swingPoints:pivots.slice(-10),findings:unique,candleCount:candles.length};
}
export function formatStructurePrice(value:number,precision:number){return value.toFixed(precision);}
