'use client';
import { useCallback, useEffect, useState } from 'react';
import { Box, Monitor } from 'lucide-react';
import { Banner, Card, ListRow, StatusPill } from '@/components/ui';
import { ago, bytes, duration, pct, verdict, type GuestHealth, type HostHealth, type LocalHealth, type ServerHealth, type Usage } from '@/lib/health/types';
import { TrendChart } from './trend-chart';
import s from './health.module.css';

const REFRESH_MS = 60_000;

export function HealthView({ initial }: { initial: ServerHealth }) {
  const [health, setHealth] = useState(initial);
  const [stale, setStale] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/server-health', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      setHealth(await res.json());
      setStale(false);
    } catch {
      setStale(true); // keep the last figures on screen, and say they're old
    }
  }, []);

  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') refresh(); };
    const t = setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, [refresh]);

  const v = verdict(health);
  const m = health.monitoring;
  const now = health.generatedAt;

  return (
    <>
      {stale && (
        <Banner tone="danger" title="Farm Tracker isn’t answering">
          These figures are from the last time it did. This page keeps trying.
        </Banner>
      )}
      <Banner tone={v.tone} title={v.title}>{v.detail}</Banner>

      {(health.local.problems.length > 0 || (m.state === 'ok' && (m.alerts.length > 0 || m.silent.length > 0))) && (
        <Card title="Needs a look" flush>
          {m.state === 'ok' && m.alerts.map((a, i) => (
            <ListRow
              key={`${a.name}${i}`} wrap title={a.summary} meta={a.since ? `Started ${ago(a.since, now)}` : undefined}
              trail={<StatusPill tone={a.critical ? 'overdue' : 'today'}>{a.critical ? 'Critical' : 'Warning'}</StatusPill>}
            />
          ))}
          {health.local.problems.map((p) => <ListRow key={p} wrap title={p} trail={<StatusPill tone="today">Warning</StatusPill>} />)}
          {m.state === 'ok' && m.silent.map((t) => (
            <ListRow key={t} wrap title={`No readings from ${t}`} meta="Its figures below may be missing" trail={<StatusPill tone="today">Warning</StatusPill>} />
          ))}
        </Card>
      )}

      {m.state === 'ok' && (
        <>
          {m.hosts.map((h) => <HostCard key={h.host} host={h} />)}
          {m.guests.length > 0 && (
            <Card title="Virtual machines and containers" flush>
              {m.guests.map((g) => <GuestRow key={g.id} guest={g} now={now} />)}
            </Card>
          )}
          {m.storage.length > 0 && (
            <Card title="Storage">
              <div className={s.meters}>{m.storage.map((d) => <Meter key={d.name} label={d.name} usage={d.usage} />)}</div>
            </Card>
          )}
        </>
      )}

      <LocalCard local={health.local} />
      {m.state === 'off' && (
        <Card title="Connect monitoring">
          <p className={s.muted}>
            Set <code>PROMETHEUS_URL</code>, <code>PROMETHEUS_USER</code> and <code>PROMETHEUS_PASSWORD</code> in Farm
            Tracker&apos;s <code>.env</code> file, then restart it. The deploy guide has the steps.
          </p>
        </Card>
      )}
    </>
  );
}

function HostCard({ host: h }: { host: HostHealth }) {
  const facts = [
    h.uptimeSec !== null && `Up ${duration(h.uptimeSec)}`,
    h.tempC !== null && `Hottest sensor ${Math.round(h.tempC)} °C`,
  ].filter(Boolean);
  return (
    <Card title={h.host}>
      {facts.length > 0 && <p className={s.muted}>{facts.join(' · ')}</p>}
      <div className={s.charts}>
        <TrendChart title="Processor" now={h.cpuPct} points={h.cpuTrend} />
        <TrendChart
          title="Memory" now={h.memory && pct(h.memory)} points={h.memoryTrend}
          detail={h.memory ? `${bytes(h.memory.used)} of ${bytes(h.memory.total)}` : undefined}
        />
      </div>
      {h.disk && <Meter label="System disk" usage={h.disk} />}
    </Card>
  );
}

function GuestRow({ guest: g, now }: { guest: GuestHealth; now: string }) {
  const meta = [
    g.running && g.cpuPct !== null && `Processor ${Math.round(g.cpuPct)}%`,
    g.running && g.memory && `Memory ${pct(g.memory)}%`,
    g.running && g.disk && `Disk ${pct(g.disk)}%`,
    g.lastBackup === 'none' ? 'No backup' : g.lastBackup ? `Backed up ${ago(g.lastBackup, now)}` : 'Backup age unknown',
  ].filter(Boolean).join(' · ');
  return (
    <ListRow
      wrap lead={g.kind === 'vm' ? <Monitor aria-label="Virtual machine" /> : <Box aria-label="Container" />}
      title={g.name} meta={<span className={s.wrapText}>{meta}</span>}
      trail={
        g.running === null ? <StatusPill tone="neutral">Unknown</StatusPill>
        : g.running ? <StatusPill tone="done">Running</StatusPill>
        : <StatusPill tone="neutral">Stopped</StatusPill>
      }
    />
  );
}

function LocalCard({ local: l }: { local: LocalHealth }) {
  return (
    <Card title="Farm Tracker" action={<StatusPill tone={l.dbOk ? 'done' : 'overdue'}>{l.dbOk ? 'Running' : 'Database down'}</StatusPill>}>
      <dl className={s.facts}>
        <dt>Database</dt>
        <dd>{l.dbOk ? `Answers in ${l.dbMs} ms` : 'Not answering'}{l.dbBytes !== null && `, ${bytes(l.dbBytes)}`}</dd>
        <dt>Last nightly backup</dt>
        <dd>{l.lastBackup ?? 'None yet'}</dd>
        <dt>Running for</dt>
        <dd>{duration(l.uptimeSec)}</dd>
        {l.version && <><dt>Version</dt><dd><code>{l.version}</code></dd></>}
      </dl>
      <div className={s.meters}>
        {l.disk && <Meter label="Disk" usage={l.disk} />}
        {l.memory && <Meter label="Memory" usage={l.memory} />}
      </div>
    </Card>
  );
}

function Meter({ label, usage }: { label: string; usage: Usage }) {
  const p = Math.min(100, pct(usage));
  return (
    <div className={s.meter}>
      <span className={s.meterLabel}>{label}</span>
      <span className={s.meterValue}><strong>{p}%</strong> {bytes(usage.used)} of {bytes(usage.total)}</span>
      <svg className={s.bar} width="100%" height="8" aria-hidden>
        <rect className={s.track} width="100%" height="8" rx="4" />
        <rect className={s.fill} width={`${p}%`} height="8" rx="4" />
      </svg>
    </div>
  );
}
