<script lang="ts">
	// What needs the viewer now: drafts to sync, approvals, Kingdee follow-up, overdue receivables and credit releases,
	// and the month's commission of everyone the viewer's policies let them see.
	// A tile shows only what the viewer's policies read and opens the table or report it counts; money stays in its own
	// currency. The outer page stays fixed while only the active drill-down table scrolls internally.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		EmptyState,
		Icon,
		InputGroup,
		Table,
		TimeInput,
		format,
		open_record,
		singular,
		sum_money,
		type Row
	} from '@norbital-ai/ui';
	import { BigDecimal } from 'effect';
	import { create_toggle_group } from '@norbital-ai/ui/behaviors';
	import { AppShell, Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		accountTotals,
		accountsRead,
		agedAccounts,
		agedEntries
	} from '../../../lib/reports/accounts.js';
	import { commissionReport } from '../../../lib/commission-report.svelte.js';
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
	const orders = $derived(ctx.catalog?.orders);
	// a narrower output (logistics) carries no commercial terms: drafts and sales are commercial work
	const commercial = $derived(Boolean(orders && orders.output === undefined));
	const ages = $derived(Boolean(ctx.catalog?.account_entries));
	const shown = $derived({
		drafts: commercial,
		approvals: Boolean(orders || ctx.catalog?.credit_releases || ctx.catalog?.parties),
		kingdee: Boolean(orders),
		overdue: ages,
		credit: Boolean(ctx.catalog?.credit_releases),
		// commission shows to whoever reads what it is counted from; whose it is, their policies say
		commission: Boolean(
			ctx.catalog?.source_payments && ctx.catalog.trade_lines && ctx.catalog.commission_rules
		)
	});
	let commissionMonth = $state<PlainDate | null>(null);
	const commission = commissionReport(
		ctx,
		() => commissionMonth ?? PlainDate.unsafe(`${day.today.slice(0, 7)}-01`),
		() => shown.commission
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
	// counted, not listed: a count reads no row
	const followUp = $derived(
		orders
			? ctx.query({ orders: { ...output, where: followUpOrders, aggregate: { count: true } } })
			: null
	);
	const failed = $derived(
		orders
			? ctx.query({ orders: { ...output, where: failedOrders, aggregate: { count: true } } })
			: null
	);
	const kingdeeCounts = $derived.by(() => {
		const all = followUp?.current?.orders.count;
		const gone = failed?.current?.orders.count;
		return all === undefined || gone === undefined ? undefined : { all, failed: gone };
	});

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

	// whoever reads the whole receivables ledger opens its report; anyone else's own figure opens nothing
	const seesLedger = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
			ctx.policies.some((policy) => ['manager', 'finance', 'crc'].includes(policy))
	);
	// what customers the viewer may see owe past its due date, on the receivables report's own figures
	const owing = $derived(ages ? ctx.query(accountsRead('sales', day.today)) : null);
	const overdue = $derived(
		owing?.current
			? accountTotals(
					agedAccounts(agedEntries(owing.current.account_entries.rows, day.today)).filter(
						(account) => account.overdue !== null
					),
					['overdue']
				)
			: null
	);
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
	// the tiles fill whole rows on a wide screen, however many the viewer's policies show
	const tiles = $derived(Object.values(shown).filter(Boolean).length);
	const across: Record<number, string> = {
		2: 'lg:grid-cols-2',
		4: 'lg:grid-cols-4',
		5: 'lg:grid-cols-5',
		6: 'lg:grid-cols-3 2xl:grid-cols-6'
	};
	// what a tile says of Kingdee when it cannot be trusted to be up to date
	const kingdeeTrouble = $derived(
		kingdeeRead?.error
			? ctx.t('dashboard.unavailable')
			: kingdeeSummary === null
				? null
				: kingdeeSummary.state === 'connected'
					? kingdeeSummary.health.status === 'healthy'
						? null
						: (kingdeeSummary.health.detail ?? ctx.t('component.kingdee_attention_hint'))
					: ctx.t(
							kingdeeSummary.state === 'not_configured'
								? 'dashboard.kingdee_not_configured'
								: kingdeeSummary.state === 'off'
									? 'component.kingdee_off'
									: 'component.kingdee_connection_error'
						)
	);
	const failedFigure = () => ({ figure: '—', note: ctx.t('dashboard.unavailable') });
	const counted = (
		value: number | undefined,
		failure: unknown,
		parts: readonly (readonly [string, number])[] = []
	) =>
		failure
			? failedFigure()
			: value === undefined
				? { figure: null }
				: {
						figure: String(value),
						note: parts
							.filter(([, count]) => count > 0)
							.map(([text, count]) => `${text} ${count}`)
							.join(' · ')
					};
	/** The first currency's amount; any other currency follows in the line below. */
	const moneyed = (
		rows: readonly { currency: string; amount: string | null; note: string }[] | null,
		failure: unknown
	) => {
		if (failure) return failedFigure();
		if (rows === null) return { figure: null };
		const [first, ...others] = rows;
		if (first === undefined) return { figure: '0' };
		const amount = ({ amount, currency }: { amount: string | null; currency: string }) =>
			format({ kind: 'money', currency }, amount, { locale: ctx.locale, currency });
		return {
			figure: amount(first),
			note: [first.note, ...others.map((row) => `${amount(row)} · ${row.note}`)].join(' · ')
		};
	};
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
		<CommissionBoard {ctx} period={commission.period} scope={commissionPicker} />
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
			<KingdeeStatusBadge {ctx} read={kingdeeRead} />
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
		</Inline>
	{/snippet}
	{#if !Object.values(shown).some(Boolean)}<EmptyState title={ctx.t('dashboard.access')} />
	{:else}
		<Stack size="fill" gap="md">
			<div
				class={['grid flex-none grid-cols-2 gap-2', across[tiles] ?? 'lg:grid-cols-3']}
				onkeydown={viewToggle.root_attrs().onkeydown}
				role="presentation"
				{@attach ctx.ui.landmarks?.anchor('queue')}
			>
				{#if shown.drafts}
					<Tile
						{...viewToggle.item_attrs('drafts')}
						{@attach viewToggle.item('drafts')}
						title={ctx.t('dashboard.drafts')}
						icon="lucide:file-pen"
						selected={opened === 'drafts'}
						{...counted(drafts?.current?.orders.total, drafts?.error)}
					/>
				{/if}
				{#if shown.approvals}
					<Tile
						{...viewToggle.item_attrs('approvals')}
						{@attach viewToggle.item('approvals')}
						title={ctx.t('dashboard.approvals')}
						icon="lucide:stamp"
						selected={opened === 'approvals'}
						{...counted(approvals?.length, requests.error, [
							[
								ctx.t('dashboard.approvals_decide'),
								approvals?.filter((row) => !row.mine).length ?? 0
							],
							[ctx.t('dashboard.approvals_mine'), approvals?.filter((row) => row.mine).length ?? 0]
						])}
					/>
				{/if}
				{#if shown.kingdee}
					<Tile
						{...viewToggle.item_attrs('kingdee')}
						{@attach viewToggle.item('kingdee')}
						title={ctx.t('dashboard.kingdee')}
						icon="lucide:refresh-cw"
						selected={opened === 'kingdee'}
						{...counted(
							kingdeeCounts?.all,
							followUp?.error ?? failed?.error,
							kingdeeCounts ? [[ctx.t('dashboard.kingdee_failed'), kingdeeCounts.failed]] : []
						)}
						{...kingdeeTrouble ? { note: kingdeeTrouble, alert: true } : {}}
					/>
				{/if}
				{#if shown.overdue}
					<Tile
						title={ctx.t('dashboard.overdue')}
						icon="lucide:clock-alert"
						{...seesLedger ? { href: analysis('aging') } : {}}
						{...moneyed(
							overdue?.map(({ currency, accounts, figures }) => ({
								currency,
								amount: figures[0]?.value ?? null,
								note: ctx.t('dashboard.customers_count', { count: accounts })
							})) ?? null,
							owing?.error ?? owing?.current?.account_entries.next
						)}
						{...kingdeeTrouble ? { note: kingdeeTrouble, alert: true } : {}}
					/>
				{/if}
				{#if shown.commission}
					<Tile
						{...viewToggle.item_attrs('commission')}
						{@attach viewToggle.item('commission')}
						title={`${ctx.t('component.commission')} · ${commission.period.slice(0, 7)}`}
						icon="lucide:hand-coins"
						selected={opened === 'commission'}
						{...moneyed(commissionTotals, commission.failed)}
					/>
				{/if}
				{#if shown.credit}
					<Tile
						title={ctx.t('component.credit_exceptions')}
						icon="lucide:shield-alert"
						href={ctx.href('operations/partners', 'credit')}
						{...counted(creditHeadline, creditReleases?.error, [
							[ctx.t('dashboard.credit_blocked'), blockedReleases],
							[ctx.t('dashboard.credit_bypassed'), bypassedReleases]
						])}
					/>
				{/if}
			</div>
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
