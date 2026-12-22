import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const symbol=(request.nextUrl.searchParams.get('symbol')||'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
  if(!/^[A-Z0-9]{3,20}$/.test(symbol)) return NextResponse.json({error:'Choose a valid market symbol.'},{status:400});
  try {
    const response=await fetch(`https://biquote.io/api/${encodeURIComponent(symbol)}`,{headers:{Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(8000)});
    const payload=await response.json();
    if(!response.ok) return NextResponse.json({error:payload?.message||'Quote provider unavailable.'},{status:response.status===404?404:502});
    const bid=Number(payload?.bid),ask=Number(payload?.ask),mid=Number(payload?.mid??(Number.isFinite(bid)&&Number.isFinite(ask)?(bid+ask)/2:NaN));
    if(!Number.isFinite(mid)||mid<=0) return NextResponse.json({error:'Provider returned an invalid quote.'},{status:502});
    return NextResponse.json({symbol,bid,ask,mid,timestamp:payload?.timestamp??payload?.time??Date.now()},{headers:{'Cache-Control':'no-store, max-age=0'}});
  } catch { return NextResponse.json({error:'Unable to retrieve the latest market quote.'},{status:502}); }
}
