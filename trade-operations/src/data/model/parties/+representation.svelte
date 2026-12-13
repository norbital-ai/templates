<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Icon,
		Popover,
		EmptyState,
		Field,
		RecordForm,
		Section,
		Table,
		Timeline,
		format,
		open_record,
		type RecordView,
		type Row,
		type TimelineEntry
	} from '@norbital-ai/ui';
	import ReleaseApproval from '../../../lib/ui/release-approval.svelte';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import OrderStatusBadge from '../../../lib/ui/order-status-badge.svelte';
	let {
		view,
		ctx
	}: {
		view: RecordView<'parties'>;
		ctx: PageContext;
	} = $props();
	const id = $derived(view.mode !== 'create' ? view.record.id : null);
	const isCustomer = $derived(
		view.mode !== 'create' && (view.record.kind === 'customer' || view.record.kind === 'both')
	);
	const creditQuery = $derived(
		id && isCustomer && ctx.catalog?.credit_snapshots
			? ctx.query({
					credit_snapshots: {
						where: { party: { eq: id } },
						fields: [
							'currency',
							'credit_limit',
							'credit_used',
							'credit_available',
							'credit_hold',
							'as_of'
						],
						order_by: { as_of: 'desc' }
					}
				})
			: null
	);
	// a narrower output (logistics) carries no commercial terms
	const commercial = $derived(ctx.catalog?.orders?.output === undefined);
	const creditEntries = $derived<TimelineEntry[]>(
		(creditQuery?.current?.credit_snapshots.rows ?? []).map((row, idx) => ({
			key: row.id,
			icon: row.credit_hold ? 'lucide:shield-alert' : 'lucide:landmark',
			tone: row.credit_hold ? 'danger' : idx === 0 ? 'brand' : 'default',
			title: format({ kind: 'instant' }, row.as_of, {
				locale: ctx.locale,
				...(ctx.tz == null ? {} : { zone: ctx.tz })
			}),
			line: [
				row.currency,
				...(row.credit_limit != null
					? [
							`${ctx.t('models.credit_snapshots.fields.credit_limit')}: ${format({ kind: 'money' }, row.credit_limit, { locale: ctx.locale, currency: row.currency })}`
						]
					: []),
				...(row.credit_used != null
					? [
							`${ctx.t('models.credit_snapshots.fields.credit_used')}: ${format({ kind: 'money' }, row.credit_used, { locale: ctx.locale, currency: row.currency })}`
						]
					: []),
				...(row.credit_available != null
					? [
							`${ctx.t('models.credit_snapshots.fields.credit_available')}: ${format({ kind: 'money' }, row.credit_available, { locale: ctx.locale, currency: row.currency })}`
						]
					: [])
			],
			...(row.credit_hold
				? {
						mark: {
							text: ctx.t('models.credit_snapshots.fields.credit_hold'),
							variant: 'destructive' as const
						}
					}
				: {}),
			interaction: { kind: 'pick', onpick: () => open_record('credit_snapshots', row.id) }
		}))
	);
	const canClassify = $derived(Boolean(ctx.catalog?.parties?.update));
	const kingdeeRead = $derived(
		ctx.catalog?.sys_integration ? ctx.query(kingdeeIntegrationRead) : null
	);
	const kingdeeSummary = $derived.by(() => {
		const rows = kingdeeRead?.current?.sys_integration.rows;
		if (!rows) return null;
		const sourceId = view.mode !== 'create' ? view.record.source : null;
		const matched = sourceId ? rows.filter((r) => r.id === sourceId) : rows;
		return workspaceKingdeeSummary(matched);
	});
	const syncFailure = $derived(
		view.mode !== 'create' && view.record.$sync?.kingdee?.status === 'failed'
			? { message: view.record.$sync.kingdee.message?.trim() || null }
			: null
	);
</script>

{#snippet contacts()}{#if id}<Table
			{ctx}
			of="contacts"
			where={{ party: { eq: id } }}
			columns={['name', 'email', 'phone', 'job_title', 'primary']}
			order_by={[{ primary: 'desc' }, { name: 'asc' }]}
			toolbar={{
				new: ctx.catalog?.contacts?.create
					? () => open_record('contacts', 'new', { values: { party: id } })
					: false
			}}
		/>{/if}{/snippet}
{#snippet orderStatusCell({ row }: { field: string; row: Row })}
	<OrderStatusBadge {ctx} {row} />
{/snippet}
{#snippet orders()}{#if id}<Table
			{ctx}
			of="orders"
			where={{ party: { eq: id } }}
			columns={[
				'number',
				{
					field: ctx.catalog?.orders?.fields?.kingdee ? 'kingdee' : 'status',
					label: ctx.t('component.order_status'),
					cell: orderStatusCell
				},
				'ordered_on',
				...(commercial ? (['total'] as const) : [])
			]}
			toolbar={{ new: false }}
		/>{/if}{/snippet}
{#snippet approvalCell({ row }: { row: Row })}<ReleaseApproval {ctx} {row} />{/snippet}
{#snippet releases()}{#if id}<Table
			{ctx}
			of="credit_releases"
			where={{ party: { eq: id } }}
			columns={[
				'bill_number',
				'order',
				'source_status',
				{
					field: 'approval_status',
					label: ctx.t('models.credit_releases.fields.approval_status'),
					cell: approvalCell
				},
				...(commercial ? (['bill_amount', 'over_limit', 'overdue_days'] as const) : []),
				'route',
				'observed_at'
			]}
			order_by={{ observed_at: 'desc' }}
			toolbar={{ new: false }}
		/>{/if}{/snippet}

{#snippet credit()}{#if id && isCustomer && ctx.catalog?.credit_snapshots}
		<Section title={ctx.t('models.credit_snapshots.label')} icon="lucide:landmark">
			<Timeline entries={creditEntries} label={ctx.t('models.credit_snapshots.label')}>
				{#snippet empty()}
					<EmptyState
						title={ctx.t('component.credit_snapshots_empty')}
						hint={kingdeeSummary && kingdeeSummary.state !== 'connected'
							? ctx.t('component.kingdee_empty_connect_hint')
							: ''}
					/>
				{/snippet}
			</Timeline>
		</Section>
	{/if}{/snippet}
<RecordForm
	{ctx}
	{view}
	{...canClassify ? {} : { lock: ctx.t('component.kingdee_readonly') }}
	tabs={[
		{ name: 'poc', title: ctx.t('component.poc'), body: contacts },
		{ name: 'orders', title: ctx.t('component.orders'), body: orders },
		...(isCustomer && ctx.catalog?.credit_releases
			? [
					{
						name: 'credit_releases',
						title: ctx.t('models.credit_releases.label'),
						body: releases
					}
				]
			: [])
	]}
>
	<!-- Kingdee owns master fields; workspace profile and credit targets live locally and survive re-sync -->
	<Section first name="partner">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="name" readonly />
			<Field {ctx} name="external_code" readonly />
			<Field {ctx} name="source_number" readonly />
			<Field {ctx} name="kind" readonly />
			<Field {ctx} name="region" readonly />
			<Field {ctx} name="currency" readonly />
			<Field {ctx} name="phone" readonly />
			<Field {ctx} name="active" readonly />
			<Field {ctx} name="source_updated_at" readonly />
			<Field {ctx} name="address" readonly wide />
		</Grid>
	</Section>
	<Section name="profile" icon="lucide:id-card" title={ctx.t('section.partner_profile')}>
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="related_party" />
			<Field {ctx} name="tax_id" />
			<Field {ctx} name="bank_name" />
			<Field {ctx} name="bank_account" />
			<Field {ctx} name="profile_notes" wide />
		</Grid>
	</Section>
	{#if id && isCustomer}
		<Section
			name="credit_target"
			icon="lucide:sliders-horizontal"
			title={ctx.t('section.credit_limit_adjustment')}
		>
			{#snippet actions()}
				{@const configWarning =
					kingdeeSummary && kingdeeSummary.state !== 'connected'
						? ctx.t('component.credit_limit_kingdee_disconnected')
						: kingdeeSummary && !kingdeeSummary.directCreditWrite
							? ctx.t('component.credit_limit_direct_write_off')
							: null}
				{@const syncWarning = syncFailure
					? (syncFailure.message ?? ctx.t('dashboard.kingdee_failed'))
					: null}
				{@const warning = syncWarning ?? configWarning}
				<span class="inline-flex size-8 shrink-0 pointer-coarse:size-11">
					{#if warning}
						<Popover.Root>
							<Popover.Trigger
								class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent"
								aria-label={warning}
								title={warning}
							>
								<Icon
									name="lucide:triangle-alert"
									class={syncFailure ? 'size-4 text-destructive' : 'size-4 text-tone-warning-text'}
								/>
							</Popover.Trigger>
							<Popover.Content align="end" max_width={384} class="wrap-anywhere">
								<Stack gap="xs">
									{#if configWarning}
										<p class="text-sm text-muted-foreground">{configWarning}</p>
									{/if}
									{#if syncWarning}
										<p class="text-sm text-destructive">{syncWarning}</p>
									{/if}
								</Stack>
							</Popover.Content>
						</Popover.Root>
					{/if}
				</span>
			{/snippet}<Stack gap="sm">
				<p class="text-xs text-muted-foreground">
					{ctx.t('component.credit_limit_adjustment_help')}
				</p>
				<Grid gap="md" minimum="compact">
					<Field {ctx} name="credit_limit_target" />
					<Field {ctx} name="credit_days_target" />
				</Grid>
			</Stack>
		</Section>
	{/if}
	{@render credit()}
</RecordForm>
