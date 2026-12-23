'use client';
import { useEffect, useState } from 'react';

/** The note id in the address (#note_…), when a notification opened this page. */
export function useLinkedNote(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setId(window.location.hash.slice(1) || null);
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return id;
}
