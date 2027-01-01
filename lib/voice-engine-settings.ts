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

function enabledColumn(workspace: VoiceWorkspace) {
  return workspace === 'live_chart'
    ? 'live_chart_gemini_tts_enabled'
    : 'analyze_gemini_tts_enabled';
}

export async function getGeminiTtsEnabled(workspace: VoiceWorkspace = 'analyze'): Promise<boolean> {
  const column = enabledColumn(workspace);
  const { data, error } = await getClient()
    .from('voice_engine_settings')
    .select(column)
    .eq('id', 1)
    .single();

  if (error) throw new Error(`Unable to read ${workspace} voice settings: ${error.message}`);
  return data[column] === true;
}

export async function setGeminiTtsEnabled(
  workspace: VoiceWorkspace,
  enabled: boolean,
): Promise<boolean> {
  const column = enabledColumn(workspace);
  const { data, error } = await getClient()
    .from('voice_engine_settings')
    .update({
      [column]: enabled,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1)
    .select(column)
    .single();

  if (error) throw new Error(`Unable to update ${workspace} voice settings: ${error.message}`);
  return data[column] === true;
}
