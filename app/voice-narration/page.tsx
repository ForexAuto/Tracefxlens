import type { Metadata } from 'next';
import { VoiceNarrationWorkspace } from '@/components/voice-narration-workspace';

export const metadata: Metadata = {
  title: 'Voice Narration — TraceFX Lens',
  description: 'Choose the voice engine used for automatic TraceFX Lens analysis narration.',
};

export default function VoiceNarrationPage() {
  return <VoiceNarrationWorkspace />;
}
