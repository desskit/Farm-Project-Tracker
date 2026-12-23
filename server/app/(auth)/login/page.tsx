import { Suspense } from 'react';
import { oidcConfig } from '@/lib/auth/oidc';
import { LoginForm } from './login-form';

// Whether single sign-on is offered depends on the server's settings, not the build's.
export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm ssoName={oidcConfig()?.name ?? null} />
    </Suspense>
  );
}
