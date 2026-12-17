import { Suspense } from 'react';
import { LoginForm } from '@/components/login-form';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="min-h-[78vh] bg-[#090D16]" />}>
      <LoginForm />
    </Suspense>
  );
}
