<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal, Schema } from 'effect';
	import { Decimal, id_of, type Id } from '@norbital-ai/fuselage';
	import {
		Alert,
		Badge,
		Button,
		Checkbox,
		Field,
		FieldControl,
		Form,
		MoneyInput,
		RecordShell,
		Section,
		SegmentedControl,
		Table,
		Textarea,
		format,
		open_record,
		use_act,
		type Col,
		type RecordView
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import {
		allocateDeliverySlots,
		amountByFid,
		isAdvanceSettlement,
		raiseToFit,
		sumDeliveryAmounts,
		type CreditReleaseDeliveryItem
	} from '../../../lib/credit-release.js';
	import { releaseAsker } from '../../../lib/order-review.js';
	import { accountsRead, agedAccounts, agedEntries } from '../../../lib/reports/accounts.js';
	import ReleaseApproval from '../../../lib/ui/release-approval.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';

	let {
		view,
		ctx
	}: {
		view: RecordView<'credit_releases'>;
		ctx: PageContext;
	} = $props();

	const isOrderId = Schema.is(id_of('orders'));
	const commercial = $derived(ctx.catalog?.credit_releases?.query === undefined);
	const day = ctx.clock('day');
	const isFinance = $derived(ctx.policies.includes('finance'));
	const kingdeeRead = $derived(
		ctx.catalog?.sys_integration ? ctx.query.sys_integration(kingdeeIntegrationRead) : null
	);
	const owing = $derived(
		view.mode !== 'create' && commercial && ctx.catalog?.account_entries
			? ctx.query.account_entries(accountsRead('sales', day.today, view.record.party))
			: null
	);
	const account = $derived.by(() => {
		if (view.mode === 'create' || !owing?.current) return null;
		const { currency } = view.record;
		const accounts = agedAccounts(agedEntries(owing.current.rows, day.today));
		return accounts.find((one) => one.currency === currency) ?? accounts[0] ?? null;
	});

	const creditOf = $derived(view.mode !== 'create' ? view.record : null);
	const linkedOrderIds = $derived.by(() => {
		const ids = new Set<Id<'orders'>>();
		if (!creditOf) return [...ids];
		for (const d of creditOf.deliveries) {
			if (d.order != null && isOrderId(d.order)) ids.add(d.order);
		}
		return [...ids];
	});
	const customerReads = $derived(
		creditOf
			? {
					credit:
						commercial && ctx.catalog?.credit_snapshots
							? ctx.query.credit_snapshots({
									name: 'row',
									where: { party: { eq: creditOf.party } },
									limit: 1
								})
							: null,
					orders:
						commercial && linkedOrderIds.length > 0 && ctx.catalog?.orders
							? ctx.query.orders({
									name: 'terms',
									where: { id: { in: linkedOrderIds } },
									limit: linkedOrderIds.length
								})
							: null
				}
			: null
	);
	const customerError = $derived(
		customerReads?.credit?.error ?? customerReads?.orders?.error ?? null
	);
	const snapshot = $derived(customerReads?.credit?.current?.rows[0] ?? null);
	const ordersLoaded = $derived(!customerReads?.orders ? [] : customerReads.orders.current?.rows);
	const termsList = $derived([
		...new Set(
			(ordersLoaded ?? []).flatMap((o) => (o.payment_terms?.name ? [o.payment_terms.name] : []))
		)
	]);
	const advanceTerm = $derived(termsList.find((name) => isAdvanceSettlement(name)) ?? null);
	const credit = $derived(
		snapshot && snapshot.credit_limit !== null && snapshot.credit_used !== null
			? { credit_limit: snapshot.credit_limit, credit_used: snapshot.credit_used }
			: null
	);

	const kingdeeSummary = $derived.by(() => {
		const rows = kingdeeRead?.current?.rows;
		if (!rows) return null;
		const sourceId = view.mode !== 'create' ? view.record.source : null;
		const matched = sourceId ? rows.filter((r) => r.id === sourceId) : rows;
		return workspaceKingdeeSummary(matched);
	});
	const written = $derived(
		kingdeeSummary?.state === 'connected' && kingdeeSummary.directCreditWrite
	);
	const money = (amount: string) =>
		format({ kind: 'money' }, amount, {
			locale: ctx.locale,
			currency: view.mode === 'create' ? 'CNY' : view.record.currency
		});

	const amountsMap = $derived(
		view.mode !== 'create' && commercial && 'delivery_amounts' in view.record
			? amountByFid(view.record.delivery_amounts)
			: new Map<string, string>()
	);
	const deliveries = $derived<readonly CreditReleaseDeliveryItem[]>(
		view.mode !== 'create' ? view.record.deliveries : []
	);
	const blockedDeliveries = $derived(deliveries.filter((d) => d.status === 'blocked'));

	/** Whether this person may ask for the release; `closed` where there is none to ask for. */
	const asking = $derived.by(() => {
		if (
			view.mode === 'create' ||
			view.record.source_status !== 'blocked' ||
			view.record.approval_status !== 'none' ||
			view.record.$approval
		)
			return 'closed';
		return releaseAsker(ctx, ordersLoaded);
	});
	const canRequest = $derived(asking === 'may');

	const save = use_act(ctx);
	let route = $state<'one_time' | 'permanent'>('one_time');
	let excludedFids = $state<readonly string[]>([]);
	let customRaiseTo = $state<string | null>(null);
	let reason = $state('');
	let ageingNote = $state('');
	let noteFor: string | null = null;
	watch(
		() => (view.mode === 'create' ? null : `${view.record.id}:${view.record.revision}`),
		(key) => {
			if (key === null || key === noteFor || view.mode === 'create') return;
			noteFor = key;
			ageingNote = view.record.ageing_note ?? '';
			excludedFids = [];
			customRaiseTo = null;
		}
	);

	const selectedDeliveries = $derived.by((): readonly CreditReleaseDeliveryItem[] => {
		if (view.mode === 'create') return [];
		if (view.record.approval_status === 'approved') {
			const approved = new Set(view.record.approved_fids ?? []);
			return blockedDeliveries.filter((d) => approved.size === 0 || approved.has(d.fid));
		}
		const excluded = new Set(excludedFids);
		return blockedDeliveries.filter((d) => !excluded.has(d.fid));
	});
	const overLimit = $derived(
		selectedDeliveries.some((d) => d.block_reasons.includes('over_limit'))
	);
	const selectedAmounts = $derived(
		selectedDeliveries.flatMap((d) => {
			const amt = amountsMap.get(d.fid);
			return amt === undefined ? [] : [amt];
		})
	);
	const defaultRaise = $derived(
		credit === null || !overLimit || selectedDeliveries.length === 0
			? null
			: raiseToFit(credit, selectedAmounts)
	);
	const asks = $derived(defaultRaise === null ? 'one_time' : route);
	const effectiveRaiseTo = $derived.by(() => {
		if (view.mode === 'create') return null;
		if (view.record.approval_status === 'approved') return view.record.raise_to;
		if (asks !== 'permanent' || defaultRaise === null) return null;
		return customRaiseTo ?? defaultRaise.raise_to;
	});

	/** Live impact calculation of either the active draft decision or the submitted/approved decision. */
	const impact = $derived.by(() => {
		if (view.mode === 'create' || !commercial || credit === null) return null;
		const rec = view.record;
		if (rec.source_status !== 'blocked') return null;
		const activeRoute = rec.approval_status === 'approved' ? rec.route : asks;
		if (!activeRoute) return null;
		const itemsWithAmt = selectedDeliveries.map((d) => ({
			fid: d.fid,
			amount: amountsMap.get(d.fid) ?? null
		}));
		if (activeRoute === 'one_time') {
			const totalSelected = sumDeliveryAmounts(itemsWithAmt.map((x) => x.amount)) ?? '0.00';
			const usedAfter = Decimal.text(
				BigDecimal.sum(
					BigDecimal.fromStringUnsafe(credit.credit_used),
					BigDecimal.fromStringUnsafe(totalSelected)
				),
				2
			);
			const availableAfter = Decimal.text(
				BigDecimal.subtract(
					BigDecimal.fromStringUnsafe(credit.credit_limit),
					BigDecimal.fromStringUnsafe(usedAfter)
				),
				2
			);
			return {
				route: 'one_time' as const,
				limitBefore: credit.credit_limit,
				limitAfter: credit.credit_limit,
				fittingFids: new Set(itemsWithAmt.map((x) => x.fid)),
				overflowFids: new Set<string>(),
				fittingCount: itemsWithAmt.length,
				totalCount: blockedDeliveries.length,
				usedAfter,
				availableAfter,
				capInvalid: false
			};
		}
		const ceiling = effectiveRaiseTo ?? credit.credit_limit;
		const parsedCeiling = BigDecimal.fromString(ceiling);
		const liveLimit = BigDecimal.fromStringUnsafe(credit.credit_limit);
		const capBelowLimit =
			parsedCeiling._tag === 'None' || BigDecimal.isLessThan(parsedCeiling.value, liveLimit);
		const safeCeiling = capBelowLimit ? credit.credit_limit : ceiling;
		const slots = allocateDeliverySlots(
			credit.credit_limit,
			safeCeiling,
			credit.credit_used,
			itemsWithAmt
		);
		return {
			route: 'permanent' as const,
			limitBefore: credit.credit_limit,
			limitAfter: slots.limitNeeded,
			ceiling: safeCeiling,
			fittingFids: new Set(slots.fitting.map((x) => x.fid)),
			overflowFids: new Set(slots.overflow.map((x) => x.fid)),
			fittingCount: slots.fitting.length,
			totalCount: blockedDeliveries.length,
			usedAfter: slots.usedAfter,
			availableAfter: slots.availableAfter,
			capInvalid: capBelowLimit || slots.fitting.length === 0
		};
	});

	/** Submitted permanent raise whose ceiling no longer fits any waiting approved DO, or limit was lowered. */
	const outgrown = $derived.by(() => {
		if (view.mode === 'create' || credit === null) return false;
		const { approval_status, source_status, route: r, raise_from, raise_to } = view.record;
		if (approval_status !== 'approved' || source_status !== 'blocked' || r !== 'permanent')
			return false;
		if (raise_from == null || raise_to == null) return false;
		if (
			BigDecimal.isLessThan(
				BigDecimal.fromStringUnsafe(credit.credit_limit),
				BigDecimal.fromStringUnsafe(raise_from)
			)
		)
			return true;
		return impact !== null && impact.fittingCount === 0;
	});

	/** Only genuinely actionable notices — never duplicates the header's Under approval badge. */
	const notices = $derived.by(() => {
		if (view.mode === 'create') return [];
		const rec = view.record;
		const sync = rec.$sync?.kingdee;
		const bad = (text: string) => ({ tone: 'destructive' as const, text });
		const told = (text: string) => ({ tone: 'info' as const, text });
		const items: { readonly tone: 'destructive' | 'info'; readonly text: string }[] = [];
		if (sync?.status === 'failed' && sync.message) items.push(bad(sync.message));
		else if (
			rec.status === 'approved' &&
			!rec.$approval &&
			sync?.status === 'pending' &&
			kingdeeSummary &&
			kingdeeSummary.state !== 'connected'
		)
			items.push(told(ctx.t('component.credit_release_sync_queued')));
		if (rec.status === 'approved' && !rec.$approval && !written) {
			items.push(
				told(
					rec.route === 'permanent' && commercial && rec.raise_to != null
						? ctx.t('component.credit_release_kis_permanent', {
								bill: rec.bill_numbers,
								limit: money(rec.raise_to)
							})
						: ctx.t('component.credit_release_kis_one_time', { bill: rec.bill_numbers })
				)
			);
		}
		if (rec.status === 'bypassed') {
			items.push(
				bad(
					ctx.t('component.credit_release_bypass_notice', {
						bill: rec.bill_numbers,
						user: rec.released_by ?? '—'
					})
				)
			);
		}
		if (outgrown) items.push(bad(ctx.t('component.credit_release_outgrown')));
		return items;
	});

	const position = $derived.by(() => {
		if (!commercial || !customerReads?.credit) return null;
		if (view.mode === 'create' || customerReads.credit.current === undefined) return null;
		const said = (amount: string | null | undefined) => (amount == null ? '—' : money(amount));
		return [
			{
				key: view.record.currency,
				figures: [
					{
						label: ctx.t('models.credit_snapshots.fields.credit_limit'),
						value: said(snapshot?.credit_limit)
					},
					{
						label: ctx.t('models.credit_snapshots.fields.credit_used'),
						value: said(snapshot?.credit_used)
					},
					{
						label: ctx.t('models.credit_snapshots.fields.credit_available'),
						value: said(snapshot?.credit_available)
					}
				]
			}
		];
	});

	const impactFigures = $derived.by(() => {
		if (!impact || view.mode === 'create') return null;
		return [
			{
				key: view.record.currency,
				figures: [
					{
						label: ctx.t('models.credit_snapshots.fields.credit_limit'),
						value:
							impact.route === 'permanent' && impact.limitAfter !== impact.limitBefore
								? `${money(impact.limitBefore)} → ${money(impact.limitAfter)}`
								: money(impact.limitBefore)
					},
					{
						label: ctx.t('component.credit_release_dos_to_audit'),
						value: `${impact.fittingCount} / ${impact.totalCount}`
					},
					{
						label: ctx.t('component.credit_release_used_after'),
						value: money(impact.usedAfter)
					},
					{
						label: ctx.t('component.credit_release_available_after'),
						value: money(impact.availableAfter)
					}
				]
			}
		];
	});

	const ages = ['not_due', '1_30', '31_60', '61_90', 'over_90'] as const;
	const agingFigures = $derived.by(() => {
		if (!owing?.current) return null;
		if (!account) return [];
		const { currency } = account;
		return [
			{
				key: currency,
				figures: [
					...ages,
					...(['undated', 'unaged'] as const).filter((age) => account[age] !== null)
				].map((age) => ({
					label: ctx.t(`reports.aging.${age}`),
					value: format({ kind: 'money' }, account[age] ?? '0', { locale: ctx.locale, currency })
				}))
			}
		];
	});

	const deliveryRows = $derived.by(() => {
		const excluded = new Set(excludedFids);
		return deliveries.map((d) => {
			let outcome:
				'will_audit' | 'exceeds_limit' | 'excluded' | CreditReleaseDeliveryItem['status'] =
				d.status;
			if (d.status === 'blocked' && impact) {
				if (canRequest && excluded.has(d.fid)) outcome = 'excluded';
				else if (impact.fittingFids.has(d.fid)) outcome = 'will_audit';
				else if (impact.overflowFids.has(d.fid)) outcome = 'exceeds_limit';
				else if (view.mode !== 'create' && view.record.approval_status === 'approved')
					outcome = 'excluded';
			}
			return {
				id: d.fid,
				fid: d.fid,
				bill_number: d.bill_number,
				bill_on: d.bill_on ?? null,
				order: d.order ?? null,
				order_number: d.order_number ?? null,
				bill_amount: amountsMap.get(d.fid) ?? null,
				block_reasons: d.block_reasons,
				status: d.status,
				outcome,
				released_by: d.released_by ?? null,
				included: !excluded.has(d.fid)
			};
		});
	});
	type DeliveryRow = (typeof deliveryRows)[number];
	const deliveryColumns = $derived.by((): readonly Col<DeliveryRow>[] => {
		const currency = view.mode === 'create' ? 'CNY' : view.record.currency;
		const cols: Col<DeliveryRow>[] = [
			{
				field: 'bill_number',
				label: ctx.t('component.credit_release_col_bill'),
				cell: billCell
			},
			{
				field: 'order_number',
				label: ctx.t('component.credit_release_col_order'),
				cell: orderCell
			},
			{
				field: 'bill_on',
				label: ctx.t('component.credit_release_col_date'),
				kind: { kind: 'date' }
			}
		];
		if (commercial) {
			cols.push({
				field: 'bill_amount',
				label: ctx.t('component.credit_release_col_amount'),
				kind: { kind: 'money', currency },
				align: 'end'
			});
		}
		cols.push(
			{
				field: 'block_reasons',
				label: ctx.t('models.credit_releases.fields.block_reasons'),
				cell: reasonsCell
			},
			{
				field: 'outcome',
				label: ctx.t('models.credit_releases.fields.status'),
				cell: statusCell
			}
		);
		return cols;
	});

	const showSelection = $derived(canRequest && blockedDeliveries.length > 1);
	const canSubmit = $derived(
		canRequest &&
			selectedDeliveries.length > 0 &&
			(asks === 'one_time' || (impact !== null && !impact.capInvalid))
	);

	function toggleDelivery(fid: string, checked: boolean) {
		excludedFids = checked ? excludedFids.filter((id) => id !== fid) : [...excludedFids, fid];
		customRaiseTo = null;
	}

	function saveAgeingNote() {
		if (view.mode === 'create' || !canRequest || !isFinance || save.pending) return;
		save.run(
			ctx.update.credit_releases([
				{
					target: { id: view.record.id, revision: view.record.revision },
					set: { ageing_note: ageingNote.trim() || null }
				}
			]),
			{ saved: ctx.t('component.credit_release_ageing_note_saved') }
		);
	}

	const canAuditAgain = $derived(
		view.mode !== 'create' &&
			view.record.status === 'approved' &&
			!view.record.$approval &&
			view.record.$sync?.kingdee?.status === 'failed' &&
			written &&
			Boolean(ctx.catalog?.credit_releases?.update)
	);
	function auditAgain() {
		if (view.mode === 'create' || !canAuditAgain || save.pending) return;
		save.run(
			ctx.update.credit_releases([
				{
					target: { id: view.record.id, revision: view.record.revision },
					set: { audit_asked_at: ctx.clock('minute').now }
				}
			]),
			{ saved: ctx.t('component.credit_release_audit_asked') }
		);
	}

	function submitRelease() {
		if (view.mode === 'create' || !canSubmit || save.pending) return;
		const fids = selectedDeliveries.map((d) => d.fid);
		save.run(
			ctx.update.credit_releases([
				{
					target: { id: view.record.id, revision: view.record.revision },
					set: {
						approval_status: 'approved',
						route: asks,
						approved_fids: fids,
						...(asks === 'permanent' && customRaiseTo !== null ? { raise_to: customRaiseTo } : {}),
						reason: reason.trim() || null,
						ageing_note: ageingNote.trim() || null
					}
				}
			]),
			{
				saved: ctx.t('component.credit_release_submitted'),
				then: () => {
					route = 'one_time';
					excludedFids = [];
					customRaiseTo = null;
					reason = '';
				}
			}
		);
	}
</script>

{#snippet requestActions()}
	{@const idleLabel = ctx.t('component.credit_release_submit')}
	{@const pendingLabel = ctx.t('component.credit_release_submitting')}
	<Button variant="brand" disabled={save.pending || !canSubmit} onclick={submitRelease}>
		<span class="inline-flex flex-col items-center">
			<span>{save.pending ? pendingLabel : idleLabel}</span><span
				aria-hidden="true"
				data-reserve={save.pending ? idleLabel : pendingLabel}
			></span>
		</span>
	</Button>
	{#if isFinance}
		<Button variant="outline" disabled={save.pending} onclick={saveAgeingNote}>
			{ctx.t('component.credit_release_save_ageing_note')}
		</Button>
	{/if}
{/snippet}

{#snippet auditActions()}
	<Button variant="brand" disabled={save.pending} onclick={auditAgain}>
		{ctx.t('component.credit_release_audit_again')}
	</Button>
{/snippet}

{#snippet billCell({ row }: { row: DeliveryRow })}
	<Inline align="center" gap="xs">
		{#if showSelection && row.status === 'blocked'}
			<Checkbox
				id="credit-release-do-{row.fid}"
				checked={row.included}
				on_checked_change={(checked) => toggleDelivery(row.fid, checked)}
			/>
		{/if}
		<span class="font-medium tabular-nums">{row.bill_number}</span>
	</Inline>
{/snippet}

{#snippet orderCell({ row }: { row: DeliveryRow })}
	{#if row.order && isOrderId(row.order)}
		{@const orderId = row.order}
		<Button variant="link" onclick={() => open_record('orders', orderId)}>
			{row.order_number ?? row.order}
		</Button>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet reasonsCell({ row }: { row: DeliveryRow })}
	<Inline align="center" gap="xs">
		{#each row.block_reasons as r (r)}
			<Badge variant="outline">{ctx.t(`models.credit_releases.fields.block_reasons.${r}`)}</Badge>
		{/each}
	</Inline>
{/snippet}

{#snippet statusCell({ row }: { row: DeliveryRow })}
	<Inline align="center" gap="xs">
		{#if row.outcome === 'will_audit'}
			<Badge variant="success">{ctx.t('component.credit_release_will_audit')}</Badge>
		{:else if row.outcome === 'exceeds_limit'}
			<Badge variant="warning">{ctx.t('component.credit_release_exceeds_limit')}</Badge>
		{:else if row.outcome === 'excluded'}
			<Badge variant="outline">{ctx.t('component.credit_release_excluded')}</Badge>
		{:else}
			<Badge
				variant={row.outcome === 'blocked' || row.outcome === 'bypassed'
					? 'destructive'
					: row.outcome === 'released'
						? 'success'
						: 'outline'}
			>
				{ctx.t(`models.credit_releases.fields.status.${row.outcome}`)}
			</Badge>
			{#if row.released_by}
				<span class="text-xs text-muted-foreground">{row.released_by}</span>
			{/if}
		{/if}
	</Inline>
{/snippet}

{#snippet creditTab()}
	{#if view.mode !== 'create'}
		<Stack gap="md">
			{#if account?.overdue}
				<div>
					<Badge variant="warning">{ctx.t('component.credit_release_ar_ageing_overdue')}</Badge>
				</div>
			{/if}
			{#if owing && !owing.error}
				<Stack gap="xs">
					<span class="text-xs text-muted-foreground">
						{ctx.t('component.credit_release_ar_ageing')}
					</span>
					<ReportTotals
						rows={agingFigures}
						labels={ages.map((age) => ctx.t(`reports.aging.${age}`))}
					/>
				</Stack>
			{/if}
		</Stack>
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="credit_releases"
	mode={view.mode}
	show_changes={false}
	{...view.mode === 'create'
		? { values: view.values }
		: {
				id: view.record.id,
				lock: ctx.t('component.readonly')
			}}
	{...canRequest
		? { footer_actions: requestActions }
		: canAuditAgain
			? { footer_actions: auditActions }
			: {}}
	tabs={view.mode === 'create' || !commercial
		? []
		: [
				{
					name: 'credit',
					icon: 'lucide:shield-check',
					title: ctx.t('component.credit_release_ar_ageing'),
					body: creditTab
				}
			]}
>
	{#if view.mode !== 'create'}
		{@const rec = view.record}
		<Stack gap="md">
			{#if notices.length > 0}
				<Alert.Root
					variant={notices.some(({ tone }) => tone === 'destructive') ? 'destructive' : 'info'}
					size="sm"
				>
					<Alert.Description>
						{#each notices as notice (notice.text)}<p>{notice.text}</p>{/each}
					</Alert.Description>
				</Alert.Root>
			{/if}

			<!-- Top row: Details (left) | Decision (right) -->
			<div class="@container">
				<div class="grid grid-cols-1 gap-4 @3xl:grid-cols-2">
					<Section
						first
						name="details"
						icon="lucide:file-text"
						title={ctx.t('section.details')}
						collapsible={false}
					>
						<Stack gap="md">
							<Form {ctx} of="credit_releases" mode="view" readonly id={rec.id} record={rec}>
								<Grid gap="md" minimum="compact">
									<Field {ctx} name="party" />
									<Field {ctx} name="block_reasons" />
									{#if termsList.length > 0}
										<FieldControl
											id="credit-release-terms"
											label={ctx.t('models.orders.fields.payment_terms')}
											readonly
										>
											{termsList.join(', ')}
										</FieldControl>
									{/if}
									{#if account?.overdue}
										<FieldControl
											id="credit-release-overdue-flag"
											label={ctx.t('component.credit_release_ar_ageing')}
											readonly
										>
											<Badge variant="warning">
												{ctx.t('component.credit_release_ar_ageing_overdue')}
											</Badge>
										</FieldControl>
									{/if}
								</Grid>
							</Form>
							{#if commercial && !customerError}
								<ReportTotals
									rows={position}
									labels={[
										ctx.t('models.credit_snapshots.fields.credit_limit'),
										ctx.t('models.credit_snapshots.fields.credit_used'),
										ctx.t('models.credit_snapshots.fields.credit_available')
									]}
								/>
							{/if}
							{#if advanceTerm !== null}
								<p class="text-meta">
									{ctx.t('component.credit_release_advance_hint', { terms: advanceTerm })}
								</p>
							{/if}
						</Stack>
					</Section>

					<Section
						name="decision"
						icon="lucide:stamp"
						title={ctx.t('component.credit_release_decision')}
						collapsible={false}
					>
						{#if asking !== 'closed'}
							{#if asking === 'may_not'}
								<p class="text-meta">{ctx.t('component.credit_release_not_yours')}</p>
							{:else if asking === 'reading'}
								<p class="text-meta">{customerError?.message ?? ctx.t('dashboard.loading')}</p>
							{:else}
								<Stack gap="md">
									{#if kingdeeSummary && kingdeeSummary.state !== 'connected'}
										<p class="text-meta">
											{ctx.t('component.credit_release_kingdee_disconnected')}
										</p>
									{/if}
									<Stack gap="xs">
										{#if defaultRaise !== null}
											<SegmentedControl
												label={ctx.t('models.credit_releases.fields.route')}
												options={[
													{
														value: 'one_time',
														label: ctx.t('models.credit_releases.fields.route.one_time')
													},
													{
														value: 'permanent',
														label: ctx.t('models.credit_releases.fields.route.permanent')
													}
												]}
												value={asks}
												on_change={(next) => (route = next)}
											/>
										{:else if credit !== null || customerReads?.credit?.current !== undefined}
											<p class="text-meta">
												{ctx.t(
													overLimit
														? 'errors.credit_limit_unknown'
														: 'errors.credit_raise_overdue_only'
												)}
											</p>
										{/if}
									</Stack>
									{#if asks === 'permanent' && defaultRaise !== null}
										<FieldControl
											id="credit-release-raise-to"
											label={ctx.t('models.credit_releases.fields.raise_to')}
										>
											<Inline align="center" gap="xs">
												<div class="min-w-0 flex-1">
													<MoneyInput
														{ctx}
														id="credit-release-raise-to"
														currency={rec.currency}
														value={customRaiseTo ?? defaultRaise.raise_to}
														invalid={impact?.capInvalid === true}
														on_change={(next) => {
															customRaiseTo = typeof next === 'string' ? next : null;
														}}
													/>
												</div>
												{#if customRaiseTo !== null && customRaiseTo !== defaultRaise.raise_to}
													<Button variant="outline" onclick={() => (customRaiseTo = null)}>
														{ctx.t('component.credit_release_fit_all', {
															amount: money(defaultRaise.raise_to)
														})}
													</Button>
												{/if}
											</Inline>
										</FieldControl>
									{/if}
									<FieldControl
										id="credit-release-reason"
										label={ctx.t('models.credit_releases.fields.reason')}
										wide
									>
										<Textarea id="credit-release-reason" bind:value={reason} />
									</FieldControl>
									<FieldControl
										id="credit-release-ageing-note"
										label={ctx.t('models.credit_releases.fields.ageing_note')}
										wide
									>
										<Textarea id="credit-release-ageing-note" bind:value={ageingNote} />
									</FieldControl>
								</Stack>
							{/if}
						{:else}
							<Form {ctx} of="credit_releases" mode="view" readonly id={rec.id} record={rec}>
								<Grid gap="md" minimum="compact">
									{#if !rec.$approval}
										<FieldControl
											id="credit-release-status-ro"
											label={ctx.t('models.credit_releases.fields.status')}
											readonly
										>
											<ReleaseApproval {ctx} row={rec} />
										</FieldControl>
									{/if}
									{#if rec.route}
										<Field {ctx} name="route" />
									{/if}
									{#if commercial && rec.route === 'permanent'}
										<Field {ctx} name="raise_from" />
										<Field {ctx} name="raise_to" />
									{/if}
									{#if rec.released_by}
										<Field {ctx} name="released_by" />
									{/if}
									{#if rec.released_at}
										<Field {ctx} name="released_at" />
									{/if}
									{#if rec.reason}
										<Field {ctx} name="reason" wide />
									{/if}
									{#if rec.ageing_note}
										<Field {ctx} name="ageing_note" wide />
									{/if}
								</Grid>
							</Form>
						{/if}
					</Section>
				</div>
			</div>

			<!-- Middle full-width: Impact of decision -->
			{#if impact && impactFigures}
				<Section
					name="impact"
					icon="lucide:scale"
					title={ctx.t('component.credit_release_impact')}
					collapsible={false}
				>
					<Stack gap="sm">
						<ReportTotals
							rows={impactFigures}
							labels={[
								ctx.t('models.credit_snapshots.fields.credit_limit'),
								ctx.t('component.credit_release_dos_to_audit'),
								ctx.t('component.credit_release_used_after'),
								ctx.t('component.credit_release_available_after')
							]}
						/>
						<p class={['text-meta', impact.capInvalid ? 'text-destructive' : '']}>
							{#if impact.route === 'one_time'}
								{ctx.t('component.credit_release_impact_once', {
									count: impact.fittingCount,
									limit: money(impact.limitBefore)
								})}
							{:else if impact.capInvalid}
								{ctx.t('component.credit_release_impact_permanent_none', {
									limit: money(impact.limitBefore)
								})}
							{:else if impact.fittingCount < impact.totalCount}
								{ctx.t('component.credit_release_impact_permanent_partial', {
									fitting: impact.fittingCount,
									total: impact.totalCount,
									remaining: impact.totalCount - impact.fittingCount,
									to: money(impact.ceiling)
								})}
							{:else}
								{ctx.t('component.credit_release_impact_permanent_all', {
									count: impact.fittingCount,
									from: money(impact.limitBefore),
									to: money(impact.limitAfter)
								})}
							{/if}
						</p>
					</Stack>
				</Section>
			{/if}

			<!-- Bottom full-width: DOs affected -->
			<Section
				name="deliveries"
				icon="lucide:truck"
				title={ctx.t('component.credit_release_dos_affected', { count: deliveryRows.length })}
				collapsible={false}
			>
				<Table
					{ctx}
					of={deliveryRows}
					key="credit_release_deliveries"
					embedded
					controlled
					columns={deliveryColumns}
					toolbar={{ new: false, title: false }}
				/>
			</Section>
		</Stack>
	{/if}
</RecordShell>

<style>
	[data-reserve] {
		display: block;
		height: 0;
		visibility: hidden;
		overflow: hidden;
		white-space: nowrap;
		pointer-events: none;
		user-select: none;
	}
	[data-reserve]::after {
		content: attr(data-reserve);
	}
</style>
