<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		EmptyState,
		RecordShell,
		Surface,
		Table,
		TableSkeleton,
		Tabs
	} from '@norbital-ai/ui';
	import { AppShell, Bound, Scroll } from '@norbital-ai/ui/layout';
	import {
		CHAT_DRIVERS,
		HANDLE_FIELD_BY_DRIVER,
		resolveDeliveryChannel
	} from '../../service/channel/+service.ts';

	let { ctx }: { ctx: AppPageContext<'configuration', 'settings'> } = $props();
	const t = ctx.t;

	const read = ctx.query.portfolio_settings({ name: 'default', limit: 1 });
	const envoys = ctx.query.sys_envoy({
		name: 'default',
		where: { active: { eq: true } },
		limit: 100,
		omit: ['task', 'policies']
	});
	const bindings = ctx.query.sys_envoy_channel({
		name: 'default',
		where: { active: { eq: true } },
		limit: 100
	});
	const accounts = ctx.query.sys_integration({
		name: 'default',
		where: {
			active: { eq: true },
			owner: { is_null: true },
			integration: { in: [...CHAT_DRIVERS] }
		},
		limit: 100
	});
	const failure = $derived(read.error ?? envoys.error ?? bindings.error ?? accounts.error);
	const settings = $derived(read.current?.rows[0] ?? null);
	const incomplete = $derived(
		[envoys, bindings, accounts].some(
			(one) => one.current !== undefined && one.current.next !== null
		)
	);

	const activeChannel = $derived.by(() => {
		if (
			read.current === undefined ||
			envoys.current === undefined ||
			bindings.current === undefined ||
			accounts.current === undefined
		)
			return null;
		const { resolution } = resolveDeliveryChannel({
			envoys: envoys.current.rows,
			bindings: bindings.current.rows,
			integrations: accounts.current.rows,
			selectedId: settings?.report_channel ?? null
		});
		return resolution.kind === 'selected_ready' || resolution.kind === 'auto_single'
			? resolution.channel
			: null;
	});

	type UserHandles = {
		readonly name?: string | null;
		readonly phone?: string | null;
		readonly telegram?: string | null;
		readonly slack?: string | null;
		readonly discord?: string | null;
	};
</script>

{#snippet deliveryStatus({ row }: { row: { readonly user?: UserHandles | string | null } })}
	{#if incomplete}
		<span class="text-meta">—</span>
	{:else if activeChannel === null}
		<span class="text-meta">{t('component.subscribers.inbox_only')}</span>
	{:else}
		{@const user = typeof row.user === 'object' && row.user !== null ? row.user : null}
		{@const handleField = HANDLE_FIELD_BY_DRIVER[activeChannel.integration]}
		{@const handle = user?.[handleField] ?? null}
		{#if handle}
			<Badge variant="outline">{activeChannel.integration}: {handle}</Badge>
		{:else}
			<Badge variant="warning">
				{t('component.subscribers.missing_handle', { channel: activeChannel.integration })}
			</Badge>
		{/if}
	{/if}
{/snippet}

{#snippet bookTab()}
	{#if failure}
		<EmptyState title={failure.message} />
	{:else if read.current === undefined}
		<Scroll name="settings-loading" size="fill" inset>
			<Surface
				tone="card"
				padding="md"
				role="status"
				aria-busy="true"
				aria-label={t('component.settings.loading')}
			>
				<Bound height="16rem">
					<TableSkeleton />
				</Bound>
			</Surface>
		</Scroll>
	{:else}
		{#key settings?.id ?? 'new'}
			<RecordShell
				{ctx}
				of="portfolio_settings"
				header={false}
				{...settings === null
					? { mode: 'create' as const, values: { base_currency: 'USD' }, on_done: () => {} }
					: { id: settings.id }}
			/>
		{/key}
	{/if}
{/snippet}

{#snippet subscribersTab()}
	<Table
		{ctx}
		of="report_subscription"
		include={{ user: { fields: ['phone', 'telegram', 'slack', 'discord'] } }}
		columns={[
			'user',
			{
				field: 'id',
				label: t('component.subscribers.delivery_column'),
				cell: deliveryStatus
			}
		]}
		toolbar={{
			title: false,
			description: t(
				incomplete
					? 'component.subscribers.channels_incomplete'
					: 'component.subscribers.description'
			)
		}}
	/>
{/snippet}

<AppShell
	title={t('component.settings.title')}
	description={t('component.settings.description')}
	icon="lucide:sliders-horizontal"
	variant="full"
>
	<Tabs
		landmark="settings"
		tabs={[
			{
				name: 'book',
				title: t('component.settings.tab_book'),
				icon: 'lucide:settings',
				keep_alive: true,
				body: bookTab
			},
			{
				name: 'subscribers',
				title: t('component.subscribers.title'),
				icon: 'lucide:bell',
				body: subscribersTab
			}
		]}
	/>
</AppShell>
