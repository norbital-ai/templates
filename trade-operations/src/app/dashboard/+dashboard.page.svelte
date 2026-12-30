<script lang="ts">
	// What needs the viewer now: drafts to sync, approvals, Kingdee follow-up, overdue receivables and credit releases,
	// and the month's commission of everyone the viewer's policies let them see.
	// A tile shows only what the viewer's policies read and opens the table or report it counts; money stays in its own
	// currency. The outer page stays fixed while only the active drill-down table scrolls internally.
	import { PlainDate } from '@norbital-ai/fuselage';
	import { ConnectionBadge, type PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		EmptyState,
		Icon,
		Table,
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
	} from '../../service/accounts/+service.js';
	import { commissionReport, commissionScopes } from '../../lib/commission-report.svelte.js';
	import { ledgersRead } from '../../integration/kingdee/ledger.js';
	import CommissionBoard from '../../lib/ui/commission-board.svelte';
	import OrderStatusBadge from '../../lib/ui/order-status-badge.svelte';
	import { failedOrders, followUpOrders } from '../../service/order_state/+service.js';
	import Tile from './tile.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const me = $derived(
		ctx.actor?.kind === 'member' && ctx.catalog?.user_profiles ? ctx.actor.id : null
	);
	const mine = $derived(
		me
			? ctx.query.user_profiles({
					name: 'row',
					where: { user_id: { eq: me } },
					limit: 1
				})
			: null
	);
	const myProfile = $derived(mine?.current?.rows[0]);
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
		else open_record('user_profiles', 'new', { values: { user_id: me } });
	}
	const ledgers = $derived(
		ctx.catalog?.sys_integration ? ctx.query.sys_integration(ledgersRead) : null
	);
	const orders = $derived(ctx.catalog?.orders);
	// a narrower query (logistics) carries no commercial terms: drafts and sales are commercial work
	const commercial = $derived(Boolean(orders && orders.query === undefined));
	const ages = $derived(Boolean(ctx.catalog?.account_entries));
	const credit = $derived(
		Boolean(ctx.catalog?.credit_releases && ctx.catalog.credit_releases.query !== 'logistics')
	);
	const myCommission = $derived(commissionScopes(ctx).includes('mine'));
	const shown = $derived({
		drafts: commercial,
		approvals: Boolean(orders || ctx.catalog?.credit_releases || ctx.catalog?.parties),
		kingdee: Boolean(orders),
		overdue: ages,
		credit,
		// Personal "My Commission" expandable right on Dashboard
		commission: myCommission
	});
	const commission = commissionReport(
		ctx,
		() => (myCommission ? 'mine' : null),
		() => day.today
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
		commercial ? ctx.query.orders({ name: 'row', where: draft, limit: 1 }) : null
	);
	// counted, not listed: a count reads no row; Logistics uses its price-free `logistics` query while commercial roles use `default`
	const followUp = $derived(
		orders
			? orders.query === 'logistics'
				? ctx.query.orders({ name: 'logistics', where: followUpOrders, aggregate: { count: true } })
				: ctx.query.orders({ name: 'default', where: followUpOrders, aggregate: { count: true } })
			: null
	);
	const failed = $derived(
		orders
			? orders.query === 'logistics'
				? ctx.query.orders({ name: 'logistics', where: failedOrders, aggregate: { count: true } })
				: ctx.query.orders({ name: 'default', where: failedOrders, aggregate: { count: true } })
			: null
	);
	const kingdeeCounts = $derived.by(() => {
		const all = followUp?.current?.count;
		const gone = failed?.current?.count;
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

	// Policy-driven link to Analysis aging report: granted when viewer reads accounts + lot costs (Finance/Manager/Admin).
	const analyses = $derived(Boolean(ctx.catalog?.account_entries && ctx.catalog?.source_lot_costs));
	// what customers the viewer may see owe past its due date, on the receivables report's own figures
	const owing = $derived(ages ? ctx.query.account_entries(accountsRead('sales', day.today)) : null);
	const overdue = $derived(
		owing?.current
			? accountTotals(
					agedAccounts(agedEntries(owing.current.rows, day.today)).filter(
						(account) => account.overdue !== null
					),
					['overdue']
				)
			: null
	);
	// how many releases stand blocked or bypassed in Kingdee, counted per status in the read
	const creditReleases = $derived(
		credit
			? ctx.query.credit_releases({
					name: 'released',
					where: { source_status: { in: ['blocked', 'bypassed'] as const } },
					aggregate: { by: ['source_status'] as const },
					limit: 2
				})
			: null
	);
	const releasesIn = (status: 'blocked' | 'bypassed') =>
		creditReleases?.current?.rows.find((row) => row.key.source_status === status)?.count ?? 0;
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
		`${ctx.href('reports', 'overview')}?${new URLSearchParams({ tab, as_of: day.today })}`;
	// the tiles fill whole rows on a wide screen, however many the viewer's policies show
	const tiles = $derived(Object.values(shown).filter(Boolean).length);
	const across: Record<number, string> = {
		2: '@3xl:grid-cols-2',
		4: '@3xl:grid-cols-4',
		5: '@3xl:grid-cols-5',
		6: '@3xl:grid-cols-3 @7xl:grid-cols-6'
	};
	// what a tile says of Kingdee when it cannot be trusted to be up to date
	const kingdeeTrouble = $derived.by(() => {
		if (ledgers?.error) return ctx.t('dashboard.unavailable');
		const rows = ledgers?.current?.rows;
		if (!rows) return null;
		if (rows.length === 0) return ctx.t('dashboard.kingdee_not_configured');
		if (rows.some(({ state }) => state === 'error'))
			return ctx.t('component.kingdee_connection_error');
		const live = rows.filter(({ state }) => state === 'connected');
		if (live.length === 0) return ctx.t('component.kingdee_off');
		const asking = live.find(({ status }) => status?.health?.state === 'attention');
		return asking
			? (asking.status?.health?.message ?? ctx.t('component.kingdee_attention_hint'))
			: null;
	});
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

{#snippet table()}
	{#if opened === 'commission'}
		<CommissionBoard {ctx} of="mine" />
	{:else if opened === 'approvals'}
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
			<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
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
			<div class="@container flex-none">
				<div
					class={['grid grid-cols-2 gap-2', across[tiles] ?? '@3xl:grid-cols-3']}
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
							{...counted(drafts?.current?.total, drafts?.error)}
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
								[
									ctx.t('dashboard.approvals_mine'),
									approvals?.filter((row) => row.mine).length ?? 0
								]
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
							{...analyses ? { href: analysis('aging') } : {}}
							{...moneyed(
								overdue?.map(({ currency, accounts, figures }) => ({
									currency,
									amount: figures[0]?.value ?? null,
									note: ctx.t('dashboard.customers_count', { count: accounts })
								})) ?? null,
								owing?.error ?? owing?.current?.next
							)}
							{...kingdeeTrouble ? { note: kingdeeTrouble, alert: true } : {}}
						/>
					{/if}
					{#if shown.commission}
						<Tile
							{...viewToggle.item_attrs('commission')}
							{@attach viewToggle.item('commission')}
							title={`${ctx.t('commission.of.mine')} · ${format({ kind: 'date', precision: 'month' }, commission.period, { locale: ctx.locale })}`}
							icon="lucide:hand-coins"
							selected={opened === 'commission'}
							{...moneyed(commissionTotals, commission.failed)}
						/>
					{/if}
					{#if shown.credit}
						<Tile
							title={ctx.t('component.credit_exceptions')}
							icon="lucide:shield-alert"
							href={ctx.href('finance/credit', 'credit')}
							{...counted(creditHeadline, creditReleases?.error, [
								[ctx.t('dashboard.credit_blocked'), blockedReleases],
								[ctx.t('dashboard.credit_bypassed'), bypassedReleases]
							])}
						/>
					{/if}
				</div>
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
