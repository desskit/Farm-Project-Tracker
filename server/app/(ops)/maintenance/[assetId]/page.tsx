import { notFound } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import {
  assetById,
  readingsFor,
  latestReading,
  maintenanceForAssetWithStatus,
  maintenanceLogsFor,
  itemCostTotal,
  assetCostTotal,
} from '@/lib/data/maintenance';
import { timerStatesFor } from '@/lib/data/timers';
import { listNotes } from '@/lib/data/notes';
import { taggableOn } from '@/lib/data/taggable';
import { guidesFor, listGuides } from '@/lib/data/guides';
import { GuidesCard } from '@/app/_components/guides-card';
import { can } from '@/lib/domain/permissions';
import { listAssetDocs } from '@/lib/data/asset-docs';
import { listUsers } from '@/lib/data/users';
import { AssetDetail } from './asset-detail';
import { checkoutsFor, isCheckable } from '@/lib/data/equipment';
import { CheckoutCard } from '../../farm/equipment/checkout-buttons';
import { todayISO } from '@/lib/domain/dates';
import { AssetDocs } from './asset-docs';
import { NotesSection } from '@/app/_components/notes-section';
import s from './asset.module.css';
import { AppointmentsCard } from '@/app/_components/appointments-card';

export default async function AssetDetailPage({ params }: { params: { assetId: string } }) {
  const user = await getSessionUser();
  if (!user) return null; // middleware already guards this route

  const asset = await assetById(params.assetId);
  if (!asset) notFound();

  const [items, readings, latest, cost, people] = await Promise.all([
    maintenanceForAssetWithStatus(params.assetId),
    readingsFor(params.assetId),
    latestReading(params.assetId),
    assetCostTotal(params.assetId),
    listUsers(),
  ]);

  const itemsWithLogs = await Promise.all(
    items.map(async (item) => ({
      ...item,
      logs: await maintenanceLogsFor(item.id),
      costTotal: await itemCostTotal(item.id),
    })),
  );
  const [timers, notes, docs, checkouts, taggable] = await Promise.all([
    timerStatesFor(user.id, 'maintenance', items.map((i) => i.id)),
    listNotes('asset', params.assetId),
    listAssetDocs(params.assetId),
    isCheckable(asset.category) ? checkoutsFor(params.assetId) : Promise.resolve(null),
    taggableOn('asset', params.assetId),
  ]);

  return (
    <main className={s.wrap}>
      <AssetDetail
        asset={asset}
        items={itemsWithLogs}
        readings={readings}
        latestReading={latest}
        assetCost={cost}
        people={people}
        currentUser={user}
        timers={timers}
      />
      {checkouts && can(user, 'work.do') && (
        <CheckoutCard assetId={asset.id} name={asset.name} current={checkouts.current} history={checkouts.history} me={user.id} canManage={can(user, 'work.manage')} today={todayISO()} />
      )}
      <AppointmentsCard user={user} linkType="asset" linkId={asset.id} title="Appointments" />
      <GuidesCard parentType="asset" parentId={asset.id} linked={await guidesFor('asset', asset.id)} all={can(user, 'work.manage') ? (await listGuides()).map((g) => ({ id: g.id, title: g.title, summary: g.summary })) : []} canManage={can(user, 'work.manage')} />
      <AssetDocs assetId={asset.id} docs={docs} currentUser={user} />
      <NotesSection parentType="asset" parentId={asset.id} notes={notes} currentUser={user} taggable={taggable} />
    </main>
  );
}
