'use client';
import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

/**
 * Opening a notification, from the bell or from a phone push, lands on its page
 * with ?n=<id>. This marks it read and tidies the address.
 */
export function NotificationSeen() {
  const router = useRouter();
  const id = useSearchParams().get('n');
  useEffect(() => {
    if (!id) return;
    fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
      .then((res) => {
        if (!res.ok) return;
        const url = new URL(window.location.href);
        url.searchParams.delete('n');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
        router.refresh();
      })
      .catch(() => {}); // no signal: it stays unread, which is right
  }, [id, router]);
  return null;
}
