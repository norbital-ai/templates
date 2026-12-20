<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Field,
		FieldControl,
		RecordForm,
		Section,
		Table,
		format,
		open_record,
		type RecordView,
		type Row
	} from '@norbital-ai/ui';
	import ListState from '../../../lib/ui/list-state.svelte';
	import ReleaseApproval from '../../../lib/ui/release-approval.svelte';
	import { Grid, Scroll, Stack } from '@norbital-ai/ui/layout';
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
							'credit_days',
							'credit_used',
							'credit_available',
							'credit_hold',
							'credit_managed',
							'credit_object_present',
							'day_control',
							'control_mode',
							'control_scope',
							'as_of'
						],
						order_by: { as_of: 'desc' },
						limit: 1
					}
				})
			: null
	);
	const latestCredit = $derived(creditQuery?.current?.credit_snapshots.rows[0] ?? null);
	const creditControlQuery = $derived(
		id && isCustomer && ctx.catalog?.credit_controls
			? ctx.query({
					credit_controls: {
						...(view.mode !== 'create' && view.record.source
							? { where: { source: { eq: view.record.source } } }
							: {}),
						fields: ['enforcement', 'control_scope', 'customer_targeted', 'observed_at'],
						limit: 1
					}
				})
			: null
	);
	const creditControl = $derived(creditControlQuery?.current?.credit_controls.rows[0] ?? null);
	const effectiveMode = $derived(latestCredit?.control_mode ?? creditControl?.enforcement ?? null);
	// a narrower output (logistics) carries no commercial terms
	const commercial = $derived(ctx.catalog?.orders?.output === undefined);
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
	const creditCurrency = $derived(
		latestCredit?.currency ?? (view.mode !== 'create' ? view.record.currency : 'CNY')
	);
	const fmtMoney = (value: string | null | undefined) =>
		value == null
			? '—'
			: format({ kind: 'money' }, value, { locale: ctx.locale, currency: creditCurrency });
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
			order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
			columns={[
				'number',
				{
					field: ctx.catalog?.orders?.fields?.kingdee ? 'kingdee' : 'linked',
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
							<FieldControl
								id="party-credit-limit-ro"
								label={ctx.t('models.credit_snapshots.fields.credit_limit')}
								readonly
							>
								<span class="text-sm font-medium tabular-nums">
									{fmtMoney(latestCredit.credit_limit)}
								</span>
							</FieldControl>
							<FieldControl
								id="party-credit-days-ro"
								label={ctx.t('models.credit_snapshots.fields.credit_days')}
								readonly
							>
								<span class="text-sm font-medium tabular-nums">
									{latestCredit.credit_days == null ? '—' : String(latestCredit.credit_days)}
								</span>
							</FieldControl>
							<FieldControl
								id="party-credit-used-ro"
								label={ctx.t('models.credit_snapshots.fields.credit_used')}
								readonly
							>
								<span class="text-sm tabular-nums">{fmtMoney(latestCredit.credit_used)}</span>
							</FieldControl>
							<FieldControl
								id="party-credit-available-ro"
								label={ctx.t('models.credit_snapshots.fields.credit_available')}
								readonly
							>
								<span class="text-sm tabular-nums">
									{fmtMoney(latestCredit.credit_available)}
								</span>
							</FieldControl>
						</Grid>
						<Grid gap="md" minimum="compact">
							<FieldControl
								id="party-credit-mode-ro"
								label={ctx.t('models.credit_snapshots.fields.control_mode')}
								readonly
							>
								<span class="text-sm">
									{ctx.t(
										`models.credit_snapshots.fields.control_mode.${latestCredit.control_mode}`
									)}
								</span>
							</FieldControl>
							<FieldControl
								id="party-credit-scope-ro"
								label={ctx.t('models.credit_snapshots.fields.control_scope')}
								readonly
							>
								<span class="text-sm">
									{ctx.t(
										`models.credit_snapshots.fields.control_scope.${latestCredit.control_scope}`
									)}
								</span>
							</FieldControl>
							<FieldControl
								id="party-credit-day-control-ro"
								label={ctx.t('models.credit_snapshots.fields.day_control')}
								readonly
							>
								<span class="text-sm">
									{ctx.t(
										latestCredit.day_control
											? 'component.credit_setting_on'
											: 'component.credit_setting_off'
									)}
								</span>
							</FieldControl>
							<FieldControl
								id="party-credit-profile-ro"
								label={ctx.t('models.credit_snapshots.fields.credit_object_present')}
								readonly
							>
								<span class="text-sm">
									{ctx.t(
										latestCredit.credit_object_present
											? 'component.credit_profile_object'
											: 'component.credit_profile_card_only'
									)}
								</span>
							</FieldControl>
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
						hint={kingdeeSummary && kingdeeSummary.state !== 'connected'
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
		{ name: 'poc', title: ctx.t('component.poc'), body: contacts },
		{ name: 'orders', title: ctx.t('component.orders'), body: orders },
		...(isCustomer && ctx.catalog?.credit_snapshots
			? [{ name: 'credit', title: ctx.t('section.credit'), body: creditTab }]
			: []),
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
	<!-- Kingdee owns master fields; workspace profile fields live locally and survive re-sync -->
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
</RecordForm>
