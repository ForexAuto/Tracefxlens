import { createClient, SupabaseClient } from '@supabase/supabase-js';

export type VoiceWorkspace = 'analyze' | 'live_chart';

let client: SupabaseClient | null | undefined;

function getClient(): SupabaseClient {
  if (client) return client;

  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url.startsWith('https://') || !key || key.startsWith('MY_SUPABASE_')) {
    throw new Error('Voice engine settings require SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  }

  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

export async function getGeminiTtsEnabled(workspace: VoiceWorkspace = 'analyze'): Promise<boolean> {
  if (workspace === 'live_chart') {
    const { data, error } = await getClient()
      .from('voice_engine_settings')
      .select('live_chart_gemini_tts_enabled')
      .eq('id', 1)
      .single();

    if (error) throw new Error(`Unable to read Live Chart voice settings: ${error.message}`);
    return data.live_chart_gemini_tts_enabled === true;
  }

  const { data, error } = await getClient()
    .from('voice_engine_settings')
    .select('analyze_gemini_tts_enabled')
    .eq('id', 1)
    .single();

  if (error) throw new Error(`Unable to read Analyse voice settings: ${error.message}`);
  return data.analyze_gemini_tts_enabled === true;
}

export async function setGeminiTtsEnabled(
  workspace: VoiceWorkspace,
  enabled: boolean,
): Promise<boolean> {
  if (workspace === 'live_chart') {
    const { data, error } = await getClient()
      .from('voice_engine_settings')
      .update({
        live_chart_gemini_tts_enabled: enabled,
        updated_at: new Date().toISOString(),
      })
      .eq('id', 1)
      .select('live_chart_gemini_tts_enabled')
      .single();

    if (error) throw new Error(`Unable to update Live Chart voice settings: ${error.message}`);
    return data.live_chart_gemini_tts_enabled === true;
  }

  const { data, error } = await getClient()
    .from('voice_engine_settings')
    .update({
      analyze_gemini_tts_enabled: enabled,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1)
    .select('analyze_gemini_tts_enabled')
    .single();

  if (error) throw new Error(`Unable to update Analyse voice settings: ${error.message}`);
  return data.analyze_gemini_tts_enabled === true;
}
