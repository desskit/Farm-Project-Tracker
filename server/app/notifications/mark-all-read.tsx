'use client';
import { useMutation } from '@/lib/client/mutate';
import { Button } from '@/components/ui';

export function MarkAllRead() {
  const m = useMutation();
  return (
    <Button size="sm" variant="ghost" loading={m.busy} onClick={() => m.run({ url: '/api/notifications/read', body: { id: 'all' }, label: 'Mark notifications read' })}>
      Mark all read
    </Button>
  );
}
