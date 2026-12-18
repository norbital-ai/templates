<script lang="ts">
	// What needs the viewer now: drafts to sync, approvals, Kingdee follow-up, overdue receivables and credit releases,
	// and the month's commission for whoever a policy lets read it (their own, or their team's).
	// A tile shows only what the viewer's policies read and opens the table or report it counts; money stays in its own
	// currency. The outer page stays fixed while only the active drill-down table scrolls internally.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		EmptyState,
		Icon,
		InputGroup,
		Show,
		Table,
		TimeInput,
		open_record,
		singular,
		sum_money,
		type Kind,
		type Row
	} from '@norbital-ai/ui';
	import { BigDecimal, Effect } from 'effect';
	import { create_toggle_group } from '@norbital-ai/ui/behaviors';
	import { AppShell, Bound, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		agingSummary,
		estimateAging,
		overdueTotals,
		readAgingAt,
		receivablesDetails,
		recentReceivablesRead,
		recentSnapshots
	} from '../../../lib/reports.js';
	import { commissionReport } from '../../../lib/commission-report.svelte.js';
	import { cachedReport, viewerCacheKey, watermarkOf } from '../../../lib/report-cache.svelte.js';
	import { overdueTotalsCache } from '../../../lib/report-caches.js';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import CommissionBoard from '../../../lib/ui/commission-board.svelte';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import OrderStatusBadge from '../../../lib/ui/order-status-badge.svelte';
	import { failedOrders, followUpOrders } from './kingdee-follow-up.js';
	import Tile from './tile.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const me = $derived(
		ctx.actor?.kind === 'member' && ctx.catalog?.user_profiles ? ctx.actor.id : null
	);
	const mine = $derived(
		me
			? ctx.query({
					user_profiles: {
						where: { user_id: { eq: me } },
						fields: ['kingdee_employee_id', 'kingdee_department_id'],
						limit: 1
					},
					sys_user: { where: { id: { eq: me } }, fields: ['name'], limit: 1 }
				})
			: null
	);
	const myProfile = $derived(mine?.current?.user_profiles.rows[0]);
	// Kingdee takes an order only from an owner bound to its employee and department
	const unbound = $derived(
		Boolean(
			mine?.current &&
			!(myProfile?.kingdee_employee_id && myProfile.kingdee_department_id) &&
			ctx.policies.some((policy) => ['sales', 'procurement', 'manager'].includes(policy))
		)
	);
	function openMyProfile() {
		if (myProfile) open_record('user_profiles', myProfile.id);
		else
			open_record('user_profiles', 'new', {
				values: { user_id: me, name: mine?.current?.sys_user.rows[0]?.name ?? '' }
			});
	}
	const kingdeeRead = $derived(
		ctx.catalog?.sys_integration ? ctx.query(kingdeeIntegrationRead) : null
	);
	const kingdeeInstances = $derived(kingdeeRead?.current?.sys_integration.rows ?? null);
	const kingdeeSummary = $derived(
		kingdeeInstances === null ? null : workspaceKingdeeSummary(kingdeeInstances)
	);
	const moneyKind: Kind = { kind: 'money', currency: 'currency' };
	const orders = $derived(ctx.catalog?.orders);
	// a narrower output (logistics) carries no commercial terms: drafts and sales are commercial work
	const commercial = $derived(Boolean(orders && orders.output === undefined));
	const ages = $derived(Boolean(ctx.catalog?.transactions && ctx.catalog?.source_payments));
	const shown = $derived({
		drafts: commercial,
		approvals: Boolean(orders || ctx.catalog?.credit_releases || ctx.catalog?.parties),
		kingdee: Boolean(orders),
		overdue: ages,
		credit: Boolean(ctx.catalog?.credit_releases),
		// whose commission is the policies' to say: the page shows it to whoever holds the output they grant, and to an
		// administrator, who reads every output
		commission: Boolean(
			ctx.catalog?.source_payments &&
			((ctx.actor?.kind === 'member' && ctx.actor.admin) ||
				ctx.catalog.source_payments.output === 'commission' ||
				ctx.catalog.source_payments.outputs?.includes('commission'))
		)
	});
	let commissionMonth = $state<PlainDate | null>(null);
	const commission = commissionReport(
		ctx,
		() => commissionMonth ?? PlainDate.unsafe(`${day.today.slice(0, 7)}-01`),
		() => (shown.commission ? 'own' : null)
	);
	const commissionTotals = $derived(
		commission.rows &&
			[...Map.groupBy(commission.rows, (row) => row.currency)].map(([currency, rows]) => ({
				currency,
				amount: BigDecimal.format(
					BigDecimal.sumAll(rows.map((row) => BigDecimal.fromStringUnsafe(row.amount)))
				),
				note: `${ctx.t('reports.commission.invoices')} ${rows.reduce((count, row) => count + row.invoices, 0)}`
			}))
	);

	const draft = { linked: { eq: false }, archived: { eq: false } } as const;
	const drafts = $derived(
		commercial ? ctx.query({ orders: { where: draft, fields: ['number'], limit: 1 } }) : null
	);
	const output = $derived(orders?.output === 'logistics' ? { output: 'logistics' as const } : {});
	const followUp = $derived(
		orders
			? ctx.query({ orders: { ...output, where: followUpOrders, fields: ['number'], limit: 1 } })
			: null
	);
	const failed = $derived(
		orders
			? ctx.query({ orders: { ...output, where: failedOrders, fields: ['number'], limit: 1 } })
			: null
	);
	const kingdeeCounts = $derived(
		followUp?.current && failed?.current
			? { all: followUp.current.orders.total, failed: failed.current.orders.total }
			: undefined
	);

	// the open requests on orders, order lines, credit releases, and credit limit changes the viewer may decide or asked for
	const requests = ctx.approvals.list();
	const approvals = $derived(
		requests.current
			?.filter(
				(request) =>
					['orders', 'order_lines', 'credit_releases', 'parties'].includes(request.model) &&
					(request.mine || request.moves.some((move) => move.decision === 'approve'))
			)
			.map((request) => ({
				id: request.id,
				model: request.model,
				record: request.record,
				what: request.label ?? '',
				kind: singular(ctx, request.model),
				by: request.requester.name ?? '',
				at: request.at,
				mine: request.mine
			}))
	);

	// receivables on today: workspace-wide viewers subscribe directly to the compact `recent_entries`
	// mirror (~16 KB br, ~20 ms, live SSE delta-synced & shared with AR Aging and Credit Report).
	// Falls back to the server-side `overdue_receivables` automation only if a shard lacks the mirror,
	// and keeps row-scoped reads for sales/procurement.
	// whoever reads the receivables ledger opens its aging report; anyone else's own figure opens nothing
	const hasAccountReceivables = $derived(Boolean(ctx.catalog?.source_receivables));
	const recentReceivables = $derived(
		ages && hasAccountReceivables ? ctx.query(recentReceivablesRead) : null
	);
	const recentMirror = $derived(
		hasAccountReceivables &&
			recentReceivables?.current &&
			!recentReceivables.current.source_receivables.next &&
			kingdeeInstances !== null
			? recentSnapshots(
					recentReceivables.current.source_receivables.rows,
					kingdeeInstances.map((row) => row.id),
					day.today
				)
			: null
	);
	const directOverdue = $derived(
		recentMirror
			? overdueTotals(agingSummary(estimateAging(receivablesDetails(recentMirror, day.today))))
			: null
	);
	const needsFallbackOverdue = $derived(
		ages &&
			(!hasAccountReceivables ||
				(recentReceivables?.current !== undefined &&
					kingdeeInstances !== null &&
					recentMirror === null))
	);
	const overdueWatermark = $derived(
		!needsFallbackOverdue
			? null
			: hasAccountReceivables
				? ctx.query({
						source_receivables: { aggregate: { count: true, max: ['updated_at'] as const } },
						...(ctx.catalog?.sys_integration
							? {
									sys_integration: {
										where: { integration: { eq: 'kingdee' } },
										fields: ['active'] as const
									}
								}
							: {})
					})
				: ctx.query({
						transactions: { aggregate: { count: true, max: ['updated_at'] as const } },
						source_payments: { aggregate: { count: true, max: ['updated_at'] as const } }
					})
	);
	const overdueState = cachedReport(overdueTotalsCache, {
		key: () =>
			needsFallbackOverdue
				? `dash-overdue:${viewerCacheKey(ctx)}:${hasAccountReceivables ? 'acct' : 'own'}:${day.today}`
				: null,
		watermark: () => watermarkOf(overdueWatermark?.current),
		load: () =>
			hasAccountReceivables
				? Effect.map(
						ctx.run('overdue_receivables', { as_of: day.today }),
						(result) => result.totals
					)
				: Effect.map(
						readAgingAt(ctx, day.today, false, {
							// the tile sums per customer: it shows no invoice links and no related parties
							transactions: false,
							integrations: false,
							parties: false
						}),
						(result) =>
							overdueTotals(
								agingSummary(
									result.rows
										? result.heads.length
											? estimateAging(result.rows)
											: result.rows
										: []
								)
							)
					)
	});
	const overdue = $derived(directOverdue ?? overdueState.current ?? null);
	const overdueError = $derived(recentReceivables?.error ?? overdueState.error);
	// how many releases stand blocked or bypassed in Kingdee, counted per status in the read
	const creditReleases = $derived(
		ctx.catalog?.credit_releases
			? ctx.query({
					credit_releases: {
						...(ctx.catalog.credit_releases.output === 'logistics'
							? { output: 'logistics' as const }
							: {}),
						where: { source_status: { in: ['blocked', 'bypassed'] as const } },
						aggregate: { by: ['source_status'] as const },
						limit: 2
					}
				})
			: null
	);
	const releasesIn = (status: 'blocked' | 'bypassed') =>
		creditReleases?.current?.credit_releases.rows.find((row) => row.key.source_status === status)
			?.count ?? 0;
	const blockedReleases = $derived(releasesIn('blocked'));
	const bypassedReleases = $derived(releasesIn('bypassed'));
	const creditHeadline = $derived(
		creditReleases?.current ? blockedReleases + bypassedReleases : undefined
	);

	const opens = ['drafts', 'approvals', 'kingdee', 'commission'] as const;
	let chosen = $state<(typeof opens)[number] | null>(null);
	const opened = $derived(
		opens.find((name) => name === chosen && shown[name]) ??
			opens.find((name) => shown[name]) ??
			null
	);
	const viewToggle = create_toggle_group({
		items: () => opens.filter((name) => shown[name]),
		mode: 'single',
		value: () => (opened !== null ? [opened] : []),
		on_change: (values) => {
			const next = opens.find((name) => name === values[0]);
			if (next) chosen = next;
		}
	});
	const analysis = (tab: 'aging') =>
		`${ctx.href('operations/analysis', 'reports')}?${new URLSearchParams({ tab, as_of: day.today })}`;
	const orderColumns = $derived([
		'number',
		'party',
		'direction',
		{
			field: orders?.fields?.kingdee ? 'kingdee' : 'linked',
			label: ctx.t('component.order_status'),
			cell: orderStatusCell
		},
		...(orders?.fields?.total ? (['total'] as const) : []),
		'owner'
	] as const);
</script>

{#snippet orderStatusCell({ row }: { field: string; row: Row })}
	<OrderStatusBadge {ctx} {row} />
{/snippet}

{#snippet count(value: number | undefined, failure: unknown)}
	{#if failure}<span class="text-meta">{ctx.t('dashboard.unavailable')}</span>
	{:else if value === undefined}<span class="text-meta">{ctx.t('dashboard.loading')}</span>
	{:else}<span class="text-metric">{value}</span>{/if}
{/snippet}
{#snippet meta(parts: readonly (readonly [string, number])[])}
	{@const shownParts = parts.filter(([, value]) => value > 0)}
	{#if shownParts.length}<span class="text-meta">
			{shownParts.map(([text, value]) => `${text} ${value}`).join(' · ')}
		</span>{/if}
{/snippet}
{#snippet money(
	rows: readonly { currency: string; amount: string | null; note: string }[] | null,
	failure: unknown
)}
	{#if failure}<span class="text-meta">{ctx.t('dashboard.unavailable')}</span>
	{:else if rows === null}<span class="text-meta">{ctx.t('dashboard.loading')}</span>
	{:else if rows.length === 0}<span class="text-meta">{ctx.t('dashboard.none')}</span>
	{:else}
		{#each rows as row (row.currency)}
			<Stack as="span" gap="none">
				<span class="text-metric">
					<Show {ctx} kind={moneyKind} value={row.amount} {row} />
				</span>
				<span class="text-meta">{row.note}</span>
			</Stack>
		{/each}
	{/if}
{/snippet}

{#snippet commissionPicker()}
	<InputGroup label={ctx.t('component.price_book_month')} for="dashboard-commission-month">
		<TimeInput
			{ctx}
			id="dashboard-commission-month"
			of="date"
			precision="month"
			value={commission.period}
			on_change={(value: string | null) =>
				(commissionMonth = value === null ? null : (PlainDate.parse(value) ?? null))}
		/>
	</InputGroup>
{/snippet}
{#snippet table()}
	{#if opened === 'approvals'}
		<Table
			{ctx}
			of={approvals ?? []}
			key="dashboard_approvals"
			columns={[
				{ field: 'what', label: ctx.t('dashboard.approval_record') },
				{ field: 'kind', label: ctx.t('dashboard.approval_kind') },
				{ field: 'by', label: ctx.t('dashboard.approval_by') },
				{ field: 'at', label: ctx.t('dashboard.approval_at'), kind: { kind: 'instant' } }
			]}
			on_open={(row) => open_record(row.model, row.record)}
			toolbar={{ title: ctx.t('dashboard.approvals'), new: false, delete: false }}
		/>
	{:else if opened === 'commission'}
		<CommissionBoard {ctx} period={commission.period} own scope={commissionPicker} />
	{:else if opened}
		<Table
			{ctx}
			of="orders"
			key={`dashboard_${opened}`}
			where={opened === 'drafts' ? draft : followUpOrders}
			order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
			columns={orderColumns}
			selection_matrix_aggregation={{
				...(orders?.fields?.total ? { total: sum_money(ctx.t('models.orders.fields.total')) } : {})
			}}
			toolbar={{ title: ctx.t(`dashboard.${opened}`), new: false, delete: false }}
		>
			{#snippet empty()}<EmptyState
					title={opened === 'drafts'
						? ctx.t('dashboard.no_drafts')
						: ctx.t('dashboard.no_follow_up')}
				/>{/snippet}
		</Table>
	{/if}
{/snippet}

<AppShell
	description={ctx.t('app.dashboard.description')}
	icon="lucide:layout-dashboard"
	title={ctx.t('component.dashboard')}
	variant="page"
>
	{#snippet actions()}
		<Inline align="center" gap="xs">
			{#if me}
				<Button
					variant="outline"
					disabled={!mine?.current}
					{...unbound ? { hint: ctx.t('component.kingdee_profile_unbound_hint') } : {}}
					onclick={openMyProfile}
					{@attach ctx.ui.landmarks?.anchor('profile')}
				>
					<Icon name="lucide:id-card" />
					{ctx.t('component.kingdee_profile')}
					{#if unbound}
						<span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
					{/if}
				</Button>
			{/if}
			<KingdeeStatusBadge {ctx} read={kingdeeRead} />
		</Inline>
	{/snippet}
	{#if !Object.values(shown).some(Boolean)}<EmptyState title={ctx.t('dashboard.access')} />
	{:else}
		<Stack size="fill" gap="md">
			<Grid
				minimum="compact"
				gap="sm"
				class="flex-none"
				onkeydown={viewToggle.root_attrs().onkeydown}
				{@attach ctx.ui.landmarks?.anchor('queue')}
			>
				{#if shown.drafts}
					<Tile
						{...viewToggle.item_attrs('drafts')}
						{@attach viewToggle.item('drafts')}
						title={ctx.t('dashboard.drafts')}
						icon="lucide:file-pen"
						selected={opened === 'drafts'}
					>
						{@render count(drafts?.current?.orders.total, drafts?.error)}
						<span class="text-meta">{ctx.t('dashboard.drafts_hint')}</span>
					</Tile>
				{/if}
				{#if shown.approvals}
					<Tile
						{...viewToggle.item_attrs('approvals')}
						{@attach viewToggle.item('approvals')}
						title={ctx.t('dashboard.approvals')}
						icon="lucide:stamp"
						selected={opened === 'approvals'}
					>
						{@render count(approvals?.length, requests.error)}
						{@render meta([
							[
								ctx.t('dashboard.approvals_decide'),
								approvals?.filter((row) => !row.mine).length ?? 0
							],
							[ctx.t('dashboard.approvals_mine'), approvals?.filter((row) => row.mine).length ?? 0]
						])}
					</Tile>
				{/if}
				{#if shown.kingdee}
					<Tile
						{...viewToggle.item_attrs('kingdee')}
						{@attach viewToggle.item('kingdee')}
						title={ctx.t('dashboard.kingdee')}
						icon="lucide:refresh-cw"
						selected={opened === 'kingdee'}
					>
						{#if kingdeeRead?.error}
							<span class="text-meta">{ctx.t('dashboard.unavailable')}</span>
						{:else if kingdeeSummary?.state === 'connected' && kingdeeSummary.health.status !== 'healthy'}
							<span class="text-meta wrap-anywhere text-tone-warning-text">
								{kingdeeSummary.health.detail ?? ctx.t('component.kingdee_attention_hint')}
							</span>
						{:else if kingdeeSummary && kingdeeSummary.state !== 'connected'}
							<span
								class={kingdeeSummary.state === 'connection_error'
									? 'text-meta text-destructive'
									: 'text-meta'}
							>
								{ctx.t(
									kingdeeSummary.state === 'not_configured'
										? 'dashboard.kingdee_not_configured'
										: kingdeeSummary.state === 'off'
											? 'component.kingdee_off'
											: 'component.kingdee_connection_error'
								)}
							</span>
						{:else}
							{@render count(
								kingdeeRead && !kingdeeSummary ? undefined : kingdeeCounts?.all,
								followUp?.error ?? failed?.error
							)}
							{#if kingdeeCounts}
								{@render meta([[ctx.t('dashboard.kingdee_failed'), kingdeeCounts.failed]])}
							{/if}
						{/if}
					</Tile>
				{/if}
				{#if shown.overdue}
					<Tile
						title={[
							ctx.t('dashboard.overdue'),
							ctx.t('reports.scope.today', { date: day.today })
						].join(' · ')}
						icon="lucide:clock-alert"
						{...hasAccountReceivables ? { href: analysis('aging') } : {}}
					>
						{#if kingdeeRead?.error || (kingdeeRead && (!kingdeeSummary || kingdeeSummary.state !== 'connected' || kingdeeSummary.health.status !== 'healthy'))}
							<span class="text-meta">
								{ctx.t(kingdeeRead?.loading ? 'dashboard.loading' : 'dashboard.unavailable')}
							</span>
						{:else}
							{@render money(
								overdue?.map((row) => ({
									currency: row.currency,
									amount: row.overdue,
									note: ctx.t('dashboard.customers_count', { count: row.customers })
								})) ?? null,
								overdueError
							)}{/if}
					</Tile>
				{/if}
				{#if shown.commission}
					<Tile
						{...viewToggle.item_attrs('commission')}
						{@attach viewToggle.item('commission')}
						title={`${ctx.t('component.commission')} · ${commission.period.slice(0, 7)}`}
						icon="lucide:hand-coins"
						selected={opened === 'commission'}
					>
						{@render money(commissionTotals, commission.failed)}
					</Tile>
				{/if}
				{#if shown.credit}
					<Tile
						title={ctx.t('component.credit_exceptions')}
						icon="lucide:shield-alert"
						href={ctx.href('operations/partners', 'credit')}
					>
						{@render count(creditHeadline, creditReleases?.error)}
						{@render meta([
							[ctx.t('dashboard.credit_blocked'), blockedReleases],
							[ctx.t('dashboard.credit_bypassed'), bypassedReleases]
						])}
					</Tile>
				{/if}
			</Grid>
			{#if opened}<Bound
					size="fill"
					min_height="12rem"
					{@attach ctx.ui.landmarks?.anchor('worklist')}
				>
					{@render table()}
				</Bound>{/if}
		</Stack>
	{/if}
</AppShell>
