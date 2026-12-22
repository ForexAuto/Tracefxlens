create policy "Deny client access to voice engine settings"
on public.voice_engine_settings
for all
to anon, authenticated
using (false)
with check (false);
