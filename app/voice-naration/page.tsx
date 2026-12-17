import type { Metadata } from 'next';
import { VoiceNarationWorkspace } from '@/components/voice-naration-workspace';

export const metadata: Metadata = {
  title: 'Voice Naration — TraceFX Lens',
  description: 'A dedicated workspace for manually selecting Gemini or browser text-to-speech narration.',
};

export default function VoiceNarationPage() {
  return <VoiceNarationWorkspace />;
}
