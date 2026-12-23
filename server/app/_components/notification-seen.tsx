'use client';
import { useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/**
 * Opening a notification, from the bell or from a phone push, lands on its page
 * with ?n=<id>. This marks it read and tidies the address.
 */
export function NotificationSeen() {
  const router = useRouter();
  const pathname = usePathname();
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
        window.history.replaceState(null, '', pathname + window.location.hash);
        router.refresh();
      })
      .catch(() => {}); // no signal: it stays unread, which is right
  }, [id, pathname, router]);
  return null;
}
