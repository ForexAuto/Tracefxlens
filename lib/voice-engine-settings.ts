import { createClient, SupabaseClient } from '@supabase/supabase-js';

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

export async function getGeminiTtsEnabled(): Promise<boolean> {
  const { data, error } = await getClient()
    .from('voice_engine_settings')
    .select('gemini_tts_enabled')
    .eq('id', 1)
    .single();

  if (error) throw new Error(`Unable to read voice engine settings: ${error.message}`);
  return data.gemini_tts_enabled === true;
}

export async function setGeminiTtsEnabled(enabled: boolean): Promise<boolean> {
  const { data, error } = await getClient()
    .from('voice_engine_settings')
    .upsert({
      id: 1,
      gemini_tts_enabled: enabled,
      updated_at: new Date().toISOString(),
    })
    .select('gemini_tts_enabled')
    .single();

  if (error) throw new Error(`Unable to update voice engine settings: ${error.message}`);
  return data.gemini_tts_enabled === true;
}
