<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Field,
		FieldControl,
		RecordForm,
		Section,
		Table,
		format,
		type Row
	} from '@norbital-ai/ui';
	import ListState from '../../../lib/ui/list-state.svelte';
	import ReleaseApproval from '../../../lib/ui/release-approval.svelte';
	import { Grid, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { ledgersRead } from '../../../integration/kingdee/ledger.js';
	import OrderStatusBadge from '../../../lib/ui/order-status-badge.svelte';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'parties'>;
		ctx: ModelPageContext<'parties'>;
	} = $props();
	const id = $derived(view.mode !== 'create' ? view.record.id : null);
	const isCustomer = $derived(
		view.mode !== 'create' && (view.record.kind === 'customer' || view.record.kind === 'both')
	);
	const mode = $derived(
		ctx.match({
			commercial: [
				'admin',
				'manager',
				'finance',
				'sales',
				'sales_all_orders',
				'procurement',
				'procurement_all_orders',
				'$approval'
			],
			logistics: ['logistics'],
			configuration: ['configuration']
		})
	);
	const commercialView = $derived(mode.kind === 'commercial' ? view.for(mode.ctx) : null);
	const commercialRec = $derived(
		commercialView !== null && commercialView.mode !== 'create' ? commercialView.record : null
	);
	const contactsCtx = $derived(ctx.with({ query: { contacts: 'default' } }));
	const creditSnapCtx = $derived(ctx.with({ query: { credit_snapshots: 'row' } }));
	const creditCtrlCtx = $derived(ctx.with({ query: { credit_controls: 'row' } }));
	const contactCreateCtx = $derived(
		ctx.with({ query: { contacts: 'default' }, create: ['contacts'] })
	);
	const releasesCommercialCtx = $derived(ctx.with({ query: { credit_releases: 'default' } }));
	const releasesLogisticsCtx = $derived(ctx.with({ query: { credit_releases: 'logistics' } }));
	const creditQuery = $derived(
		id && isCustomer && creditSnapCtx !== null
			? creditSnapCtx.query.credit_snapshots({
					name: 'row',
					where: { party: { eq: id } },
					order_by: { as_of: 'desc' },
					limit: 1
				})
			: null
	);
	const latestCredit = $derived(creditQuery?.current?.rows[0] ?? null);
	const creditControlQuery = $derived(
		id && isCustomer && creditCtrlCtx !== null
			? creditCtrlCtx.query.credit_controls({
					name: 'row',
					...(commercialRec?.source ? { where: { source: { eq: commercialRec.source } } } : {}),
					limit: 1
				})
			: null
	);
	const creditControl = $derived(creditControlQuery?.current?.rows[0] ?? null);
	const effectiveMode = $derived(latestCredit?.control_mode ?? creditControl?.enforcement ?? null);
	const canClassify = $derived(ctx.with({ update: { parties: ['related_party'] } }) !== null);
	const ledgers = $derived(ctx.query.sys_integration(ledgersRead));
	const disconnected = $derived.by(() => {
		const rows = ledgers.current?.rows;
		if (!rows || commercialRec === null) return false;
		const { source } = commercialRec;
		return rows.find((ledger) => ledger.id === source)?.state !== 'connected';
	});
	const creditCurrency = $derived(latestCredit?.currency ?? commercialRec?.currency ?? 'CNY');
	const fmtMoney = (value: string | null | undefined) =>
		value == null
			? '—'
			: format({ kind: 'money' }, value, { locale: ctx.locale, currency: creditCurrency });
</script>

{#snippet contacts()}{#if id && contactsCtx !== null}<Table
			ctx={contactsCtx}
			of="contacts"
			where={{ party: { eq: id } }}
			columns={['name', 'email', 'phone', 'primary']}
			order_by={[{ primary: 'desc' }, { name: 'asc' }]}
			toolbar={{
				new:
					contactCreateCtx !== null
						? () => contactCreateCtx.open('contacts', 'new', { values: { party: id } })
						: false
			}}
		/>{/if}{/snippet}
{#snippet orderStatusCell({ row }: { field: string; row: Row })}
	<OrderStatusBadge {ctx} {row} />
{/snippet}
{#snippet orders()}{#if id}
		{#if mode.kind === 'commercial'}
			<Table
				ctx={mode.ctx}
				of="orders"
				where={{ party: { eq: id } }}
				order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
				columns={[
					'number',
					{
						field: 'kingdee',
						label: ctx.t('component.order_status'),
						cell: orderStatusCell
					},
					'ordered_on',
					'total'
				]}
				toolbar={{ new: false }}
			/>
		{:else if mode.kind === 'logistics'}
			<Table
				ctx={mode.ctx}
				of="orders"
				where={{ party: { eq: id } }}
				order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
				columns={[
					'number',
					{
						field: 'kingdee',
						label: ctx.t('component.order_status'),
						cell: orderStatusCell
					},
					'ordered_on'
				]}
				toolbar={{ new: false }}
			/>
		{/if}
	{/if}{/snippet}
{#snippet statusCell({ row }: { row: Row })}<ReleaseApproval {ctx} {row} />{/snippet}
{#snippet releases()}{#if id}
		{#if releasesCommercialCtx !== null}
			<Table
				ctx={releasesCommercialCtx}
				of="credit_releases"
				where={{ party: { eq: id } }}
				columns={[
					'bill_numbers',
					'delivery_count',
					{
						field: 'status',
						label: ctx.t('models.credit_releases.fields.status'),
						cell: statusCell
					},
					'block_reasons',
					'total_amount',
					'route',
					'observed_at'
				]}
				order_by={{ observed_at: 'desc' }}
				toolbar={{ new: false }}
			/>
		{:else if releasesLogisticsCtx !== null}
			<Table
				ctx={releasesLogisticsCtx}
				of="credit_releases"
				where={{ party: { eq: id } }}
				columns={[
					'bill_numbers',
					'delivery_count',
					{
						field: 'status',
						label: ctx.t('models.credit_releases.fields.status'),
						cell: statusCell
					},
					'block_reasons',
					'route',
					'observed_at'
				]}
				order_by={{ observed_at: 'desc' }}
				toolbar={{ new: false }}
			/>
		{/if}
	{/if}{/snippet}
{#snippet fact(id: string, label: string, text: string, tone: string)}
	<FieldControl {id} {label} readonly><span class={tone}>{text}</span></FieldControl>
{/snippet}
{#snippet creditTab()}{#if id && isCustomer}
		<Scroll name={ctx.t('section.credit')} size="fill" inset>
			<Stack gap="lg">
				{#if latestCredit}
					<Stack gap="md">
						<Grid gap="md" minimum="compact">
							<FieldControl
								id="party-credit-state-ro"
								label={ctx.t('component.setup_credit_control')}
								readonly
							>
								{#if latestCredit.credit_hold}
									<Badge variant="destructive">
										{ctx.t('models.credit_snapshots.fields.credit_hold')}
									</Badge>
								{:else if effectiveMode === 'disabled' || effectiveMode === 'off' || effectiveMode === 'warn'}
									<Badge variant="outline">
										{ctx.t(`models.credit_controls.fields.enforcement.${effectiveMode}`)}
									</Badge>
								{:else if latestCredit.credit_managed && latestCredit.control_scope !== 'none'}
									<Badge variant="success">{ctx.t('component.credit_control_active')}</Badge>
								{:else}
									<Badge variant="outline">{ctx.t('component.credit_control_inactive')}</Badge>
								{/if}
							</FieldControl>
							{@render fact(
								'party-credit-limit-ro',
								ctx.t('models.credit_snapshots.fields.credit_limit'),
								fmtMoney(latestCredit.credit_limit),
								'text-sm font-medium tabular-nums'
							)}
							{@render fact(
								'party-credit-days-ro',
								ctx.t('models.credit_snapshots.fields.credit_days'),
								latestCredit.credit_days == null ? '—' : String(latestCredit.credit_days),
								'text-sm font-medium tabular-nums'
							)}
							{@render fact(
								'party-credit-used-ro',
								ctx.t('models.credit_snapshots.fields.credit_used'),
								fmtMoney(latestCredit.credit_used),
								'text-sm tabular-nums'
							)}
							{@render fact(
								'party-credit-available-ro',
								ctx.t('models.credit_snapshots.fields.credit_available'),
								fmtMoney(latestCredit.credit_available),
								'text-sm tabular-nums'
							)}
						</Grid>
						<Grid gap="md" minimum="compact">
							{@render fact(
								'party-credit-mode-ro',
								ctx.t('models.credit_snapshots.fields.control_mode'),
								ctx.t(`models.credit_snapshots.fields.control_mode.${latestCredit.control_mode}`),
								'text-sm'
							)}
							{@render fact(
								'party-credit-scope-ro',
								ctx.t('models.credit_snapshots.fields.control_scope'),
								ctx.t(`models.credit_snapshots.fields.control_scope.${latestCredit.control_scope}`),
								'text-sm'
							)}
							{@render fact(
								'party-credit-day-control-ro',
								ctx.t('models.credit_snapshots.fields.day_control'),
								ctx.t(
									latestCredit.day_control
										? 'component.credit_setting_on'
										: 'component.credit_setting_off'
								),
								'text-sm'
							)}
							{@render fact(
								'party-credit-profile-ro',
								ctx.t('models.credit_snapshots.fields.credit_object_present'),
								ctx.t(
									latestCredit.credit_object_present
										? 'component.credit_profile_object'
										: 'component.credit_profile_card_only'
								),
								'text-sm'
							)}
						</Grid>
						<p class="text-meta">
							{ctx.t('models.credit_snapshots.fields.as_of')}: {format(
								{ kind: 'instant' },
								latestCredit.as_of,
								{ locale: ctx.locale, ...(ctx.tz == null ? {} : { zone: ctx.tz }) }
							)}
						</p>
					</Stack>
				{:else}
					<ListState
						{ctx}
						loading={creditQuery !== null &&
							creditQuery.current === undefined &&
							!creditQuery.error}
						failure={creditQuery?.error?.message ?? null}
						title={ctx.t('component.credit_snapshots_empty')}
						hint={disconnected
							? ctx.t('component.kingdee_empty_connect_hint')
							: creditControl &&
								  (creditControl.enforcement === 'disabled' || creditControl.enforcement === 'off')
								? ctx.t('component.credit_control_disabled_hint')
								: ctx.t('component.credit_customer_unmanaged_hint')}
					/>
				{/if}
			</Stack>
		</Scroll>
	{/if}{/snippet}

<RecordForm
	{ctx}
	{view}
	{...canClassify ? {} : { lock: ctx.t('component.kingdee_readonly') }}
	tabs={[
		...(contactsCtx !== null
			? [{ name: 'poc', icon: 'lucide:users', title: ctx.t('component.poc'), body: contacts }]
			: []),
		...(mode.kind !== 'configuration'
			? [
					{
						name: 'orders',
						icon: 'lucide:clipboard-list',
						title: ctx.t('component.orders'),
						body: orders
					}
				]
			: []),
		...(isCustomer && creditSnapCtx !== null
			? [
					{
						name: 'credit',
						icon: 'lucide:shield-check',
						title: ctx.t('section.credit'),
						body: creditTab
					}
				]
			: []),
		...(isCustomer && (releasesCommercialCtx !== null || releasesLogisticsCtx !== null)
			? [
					{
						name: 'credit_releases',
						icon: 'lucide:key-round',
						title: ctx.t('models.credit_releases.label'),
						body: releases
					}
				]
			: [])
	]}
>
	<!-- Kingdee owns a partner; only whether it is related to the company is kept here -->
	<Section first name="partner">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="name" readonly />
			<Field {ctx} name="source_number" readonly />
			<Field {ctx} name="kind" readonly />
			<Field {ctx} name="currency" readonly />
			<Field {ctx} name="phone" readonly wide={false} />
			<Field {ctx} name="related_party" />
			<Field {ctx} name="active" readonly />
			<Field {ctx} name="source_updated_at" readonly />
			<Field {ctx} name="address" readonly wide />
		</Grid>
	</Section>
</RecordForm>
