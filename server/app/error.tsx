'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { TriangleAlert, WifiOff } from 'lucide-react';
import { Button, ButtonLink, EmptyState } from '@/components/ui';
import s from '@/components/patterns/patterns.module.css';

type Kind = 'connection' | 'update' | 'server';

/** What kind of failure this was, from the error the page threw. */
function kindOf(error: Error & { digest?: string }): Kind {
  const text = `${error.name} ${error.message}`;
  // After an update the old page asks for code files that no longer exist.
  if (/ChunkLoadError|Loading (CSS )?chunk|dynamically imported module|Importing a module script failed/i.test(text)) return 'update';
  if (!error.digest && /Failed to fetch|Load failed|NetworkError|Network request failed|Connection closed|fetch failed|aborted/i.test(text)) return 'connection';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'connection';
  return 'server';
}

// When this page last retried by itself, so a page that keeps failing doesn't loop.
const lastAutoRetry = new Map<string, number>();

/**
 * Branded fallback for an unhandled error on any page.
 *
 * A failure is often a blip (a weak signal, the server restarting for an
 * update), so it first retries once by itself, and again whenever the phone
 * reconnects. "Try again" asks the server afresh rather than redrawing the
 * failed result. After an app update it reloads to pick up the new version.
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [kind, setKind] = useState<Kind>('server');
  const tried = useRef(false);

  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error('[ui] unhandled error', error);
    const k = kindOf(error);
    setKind(k);
    if (k === 'update') {
      window.location.reload();
      return;
    }
    const key = window.location.pathname;
    const last = lastAutoRetry.get(key) ?? 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!tried.current && Date.now() - last > 30_000 && navigator.onLine !== false) {
      tried.current = true;
      lastAutoRetry.set(key, Date.now());
      timer = setTimeout(retry, 1500);
    }
    const onOnline = () => retry();
    window.addEventListener('online', onOnline);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('online', onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  const connection = kind === 'connection';
  return (
    <main className={s.screen}>
      <EmptyState
        icon={connection ? <WifiOff /> : <TriangleAlert />}
        title={connection ? 'Connection problem' : kind === 'update' ? 'Updating…' : 'Something went wrong'}
        action={<span className={s.rowsMeta}><Button onClick={retry} loading={pending}>Try again</Button><ButtonLink href="/" variant="ghost">Back to Today</ButtonLink></span>}
      >
        {connection
          ? 'The page couldn’t load over this connection. It will try again by itself when the signal comes back. Anything you saved is kept and sent once you’re connected.'
          : kind === 'update'
            ? 'The app was just updated. Loading the new version…'
            : <>That page hit an error. Try again — if it keeps happening, tell an admin.{error.digest ? ` (ref ${error.digest})` : ''}</>}
      </EmptyState>
    </main>
  );
}
