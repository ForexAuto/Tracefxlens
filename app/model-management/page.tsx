import type { Metadata } from 'next';
import { ModelManagementWorkspace } from '@/components/model-management-workspace';

export const metadata: Metadata = {
  title: 'Model Management — TraceFX Lens',
  description: 'Manage the model used for TraceFX Lens chart analysis and monitor provider usage.',
};

export default function ModelManagementPage() {
  return <ModelManagementWorkspace />;
}
