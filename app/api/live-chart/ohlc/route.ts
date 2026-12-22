import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
const ALLOWED = new Set(['1m','5m','15m','30m','1h','4h','1d']);
export async function GET(request: NextRequest) {
  const symbol=(request.nextUrl.searchParams.get('symbol')||'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
  const interval=(request.nextUrl.searchParams.get('interval')||'1h').toLowerCase();
  const limit=Math.min(1000,Math.max(50,Math.floor(Number(request.nextUrl.searchParams.get('limit')||500))));
  if(!/^[A-Z0-9]{3,20}$/.test(symbol)||!ALLOWED.has(interval)||!Number.isFinite(limit))
    return NextResponse.json({error:'Choose a valid market symbol and supported timeframe.'},{status:400});
  try {
    const url=new URL(`https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc`);
    url.searchParams.set('interval',interval); url.searchParams.set('limit',String(limit));
    const response=await fetch(url,{headers:{Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(12000)});
    const payload=await response.json();
    if(!response.ok) return NextResponse.json({error:payload?.message||'The market data provider could not return historical candles.'},{status:response.status===404?404:502});
    const bars=Array.isArray(payload?.bars)?payload.bars.map((b:Record<string,unknown>)=>{
      const timestamp=Date.parse(String(b.openTime||'')),open=Number(b.open),high=Number(b.high),low=Number(b.low),close=Number(b.close);
      if(!Number.isFinite(timestamp)||![open,high,low,close].every(v=>Number.isFinite(v)&&v>0)||high<Math.max(open,close,low)||low>Math.min(open,close,high)) return null;
      return {timestamp,open,high,low,close,volume:Number(b.tickVolume)||0,isOpen:Boolean(b.isOpen)};
    }).filter((b:unknown)=>b!==null).sort((a:{timestamp:number},b:{timestamp:number})=>a.timestamp-b.timestamp):[];
    if(bars.length<2) return NextResponse.json({error:'The provider returned too few valid candles for this market.'},{status:502});
    return NextResponse.json({symbol,interval,source:'BiQuote · broker-aggregated mid-price candles',bars,historyWindow:'rolling',fetchedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store, max-age=0'}});
  } catch { return NextResponse.json({error:'Unable to retrieve historical market candles right now.'},{status:502}); }
}