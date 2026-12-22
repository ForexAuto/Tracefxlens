export interface MarketCandle { timestamp:number; open:number; high:number; low:number; close:number; volume?:number; }
export interface StructureFinding { kind:'BOS'|'CHoCH'|'Liquidity sweep'|'FVG'|'Equal highs'|'Equal lows'; direction:'Bullish'|'Bearish'|'Neutral'; price?:number; detail:string; timestamp?:number; }
export interface MarketStructureSnapshot { bias:'Bullish'|'Bearish'|'Range'; lastPrice:number; swingHigh:number|null; swingLow:number|null; findings:StructureFinding[]; candleCount:number; }
export function analyzeMarketStructure(input:MarketCandle[]):MarketStructureSnapshot|null{
 const candles=input.filter(c=>[c.timestamp,c.open,c.high,c.low,c.close].every(Number.isFinite)&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close,c.high)).slice(-160);
 if(candles.length<12)return null;
 const pivots:{index:number;kind:'high'|'low';price:number}[]=[];
 for(let i=2;i<candles.length-2;i++){const c=candles[i],l=candles.slice(i-2,i),r=candles.slice(i+1,i+3);if(l.every(x=>c.high>x.high)&&r.every(x=>c.high>=x.high))pivots.push({index:i,kind:'high',price:c.high});if(l.every(x=>c.low<x.low)&&r.every(x=>c.low<=x.low))pivots.push({index:i,kind:'low',price:c.low});}
 const highs=pivots.filter(p=>p.kind==='high'),lows=pivots.filter(p=>p.kind==='low'),last=candles[candles.length-1],lastHigh=highs[highs.length-1],lastLow=lows[lows.length-1];
 const tr=candles.slice(-14).map((c,i)=>{const prev=candles[Math.max(0,candles.length-14+i-1)];return Math.max(c.high-c.low,Math.abs(c.high-prev.close),Math.abs(c.low-prev.close));}),atr=tr.reduce((a,b)=>a+b,0)/tr.length;
 let bias:'Bullish'|'Bearish'|'Range'='Range';const findings:StructureFinding[]=[];
 if(lastHigh&&last.close>lastHigh.price){bias='Bullish';findings.push({kind:'BOS',direction:'Bullish',price:lastHigh.price,timestamp:last.timestamp,detail:'Latest close broke above the most recently confirmed swing high.'});}
 else if(lastLow&&last.close<lastLow.price){bias='Bearish';findings.push({kind:'BOS',direction:'Bearish',price:lastLow.price,timestamp:last.timestamp,detail:'Latest close broke below the most recently confirmed swing low.'});}
 else if(highs.length>=2&&lows.length>=2){const h1=highs[highs.length-2],h2=highs[highs.length-1],l1=lows[lows.length-2],l2=lows[lows.length-1];if(h2.price>h1.price&&l2.price>l1.price)bias='Bullish';if(h2.price<h1.price&&l2.price<l1.price)bias='Bearish';}
 if(lastHigh&&last.high>lastHigh.price&&last.close<lastHigh.price)findings.push({kind:'Liquidity sweep',direction:'Bearish',price:lastHigh.price,timestamp:last.timestamp,detail:'Price traded above the latest swing high but closed back below it (buy-side sweep candidate).'});
 if(lastLow&&last.low<lastLow.price&&last.close>lastLow.price)findings.push({kind:'Liquidity sweep',direction:'Bullish',price:lastLow.price,timestamp:last.timestamp,detail:'Price traded below the latest swing low but closed back above it (sell-side sweep candidate).'});
 const recent=candles.slice(-60);for(let i=Math.max(2,recent.length-24);i<recent.length;i++){const a=recent[i-2],b=recent[i];if(b.low>a.high)findings.push({kind:'FVG',direction:'Bullish',price:(b.low+a.high)/2,timestamp:b.timestamp,detail:'Three-candle bullish imbalance; midpoint shown. Mitigation is not yet assessed.'});if(b.high<a.low)findings.push({kind:'FVG',direction:'Bearish',price:(a.low+b.high)/2,timestamp:b.timestamp,detail:'Three-candle bearish imbalance; midpoint shown. Mitigation is not yet assessed.'});}
 const compare=(items:typeof highs,kind:'Equal highs'|'Equal lows')=>{if(items.length<2)return;const a=items[items.length-2],b=items[items.length-1];if(Math.abs(a.price-b.price)<=Math.max(atr*0.12,Math.abs(last.close)*0.00003))findings.push({kind,direction:'Neutral',price:(a.price+b.price)/2,detail:'Two confirmed pivots are within the volatility-adjusted equality tolerance.'});};
 compare(highs,'Equal highs');compare(lows,'Equal lows');
 const unique=findings.filter((f,i,all)=>all.findIndex(x=>x.kind===f.kind&&x.timestamp===f.timestamp&&x.price===f.price)===i).slice(-8).reverse();
 return {bias,lastPrice:last.close,swingHigh:lastHigh?.price??null,swingLow:lastLow?.price??null,findings:unique,candleCount:candles.length};
}
export function formatStructurePrice(value:number,precision:number){return value.toFixed(precision);}
