<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		Checkbox,
		Field,
		FieldControl,
		Form,
		Label,
		RecordShell,
		Section,
		SegmentedControl,
		Textarea,
		format,
		use_act,
		type RecordView
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import {
		creditNeeded,
		isAdvanceSettlement,
		raiseAgreed,
		raiseToFit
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
	/** The customer's credit as it is now, and their DOs held for it: no approval holds these figures still. */
	const creditOf = $derived(view.mode !== 'create' && commercial ? view.record : null);
	const customerReads = $derived(
		creditOf
			? {
					credit: ctx.query.credit_snapshots({
						name: 'row',
						where: { party: { eq: creditOf.party } },
						limit: 1
					}),
					blocked: ctx.query.credit_releases({
						name: 'blocked',
						where: { party: { eq: creditOf.party }, source_status: { eq: 'blocked' } },
						order_by: { bill_number: 'asc' },
						limit: 500
					}),
					orders: ctx.query.orders({
						name: 'terms',
						where: { id: { in: creditOf.order ? [creditOf.order] : [] } },
						limit: 1
					})
				}
			: null
	);
	const customerError = $derived(
		customerReads && Object.values(customerReads).find(({ error }) => error)?.error
	);
	const customer = $derived.by(() => {
		if (!customerReads) return null;
		const credit = customerReads.credit.current;
		const blocked = customerReads.blocked.current;
		const orders = customerReads.orders.current;
		return credit && blocked && orders
			? { credit: credit.rows[0], blocked: blocked.rows, order: orders.rows[0] ?? null }
			: null;
	});
	const snapshot = $derived(customer?.credit);
	/** What the order it ships is paid by. */
	const terms = $derived(customer?.order?.payment_terms?.name ?? null);
	const credit = $derived(
		snapshot && snapshot.credit_limit !== null && snapshot.credit_used !== null
			? { credit_limit: snapshot.credit_limit, credit_used: snapshot.credit_used }
			: null
	);
	const others = $derived(
		(customer?.blocked ?? []).filter((one) => view.mode !== 'create' && one.id !== view.record.id)
	);
	const approved = $derived(others.filter((one) => one.approval_status === 'approved'));
	/** One request at a time for a customer: its approvers decide on all it comes to. */
	const askedAlready = $derived(approved.some((one) => one.$approval));
	const kingdeeSummary = $derived.by(() => {
		const rows = kingdeeRead?.current?.rows;
		if (!rows) return null;
		const sourceId = view.mode !== 'create' ? view.record.source : null;
		const matched = sourceId ? rows.filter((r) => r.id === sourceId) : rows;
		return workspaceKingdeeSummary(matched);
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
	const money = (amount: string) =>
		format({ kind: 'money' }, amount, {
			locale: ctx.locale,
			currency: view.mode === 'create' ? 'CNY' : view.record.currency
		});
	/** Where the release stands, in one notice: what failed or waits in Kingdee, then what it means. */
	const notices = $derived.by(() => {
		if (view.mode === 'create') return [];
		const rec = view.record;
		const sync = rec.$sync?.kingdee;
		const bad = (text: string) => ({ tone: 'destructive' as const, text });
		const told = (text: string) => ({ tone: 'info' as const, text });
		const standing = rec.$approval
			? told(ctx.t('component.credit_release_waiting', { bill: rec.bill_number }))
			: rec.status === 'approved'
				? told(
						rec.route === 'permanent'
							? commercial && rec.raise_to != null
								? ctx.t(
										written
											? 'component.credit_release_kis_permanent_sent'
											: 'component.credit_release_kis_permanent',
										{
											bill: rec.bill_number,
											limit: money(rec.raise_to)
										}
									)
								: ctx.t('component.credit_release_kis_limit', { bill: rec.bill_number })
							: ctx.t(
									written
										? 'component.credit_release_kis_audit'
										: 'component.credit_release_kis_one_time',
									{ bill: rec.bill_number }
								)
					)
				: rec.status === 'bypassed'
					? bad(
							ctx.t('component.credit_release_bypass_notice', {
								bill: rec.bill_number,
								user: rec.released_by ?? '—'
							})
						)
					: null;
		return [
			sync?.status === 'failed' && sync.message
				? bad(sync.message)
				: rec.status === 'approved' &&
					  !rec.$approval &&
					  sync?.status === 'pending' &&
					  kingdeeSummary &&
					  kingdeeSummary.state !== 'connected'
					? told(ctx.t('component.credit_release_sync_queued'))
					: null,
			standing,
			outgrown ? bad(ctx.t('component.credit_release_outgrown')) : null
		].filter((notice) => notice !== null);
	});
	/** Whether this person may ask for the release; `closed` where there is none to ask for. */
	const asking = $derived.by(() => {
		if (
			view.mode === 'create' ||
			view.record.source_status !== 'blocked' ||
			view.record.approval_status !== 'none' ||
			view.record.$approval
		)
			return 'closed';
		return releaseAsker(ctx, customer ? customer.order : undefined);
	});
	const canRequest = $derived(asking === 'may');
	// an approved release changes the limit in Kingdee itself, or someone does it there
	const written = $derived(
		kingdeeSummary?.state === 'connected' && kingdeeSummary.directCreditWrite
	);
	const save = use_act(ctx);

	let route = $state<'one_time' | 'permanent'>('one_time');
	/** The customer's other blocked DOs that go with this one. */
	let ticked = $state<readonly string[]>([]);
	let reason = $state('');
	let ageingNote = $state('');
	let noteFor: string | null = null;
	watch(
		() => (view.mode === 'create' ? null : `${view.record.id}:${view.record.revision}`),
		(key) => {
			if (key === null || key === noteFor || view.mode === 'create') return;
			noteFor = key;
			ageingNote = view.record.ageing_note ?? '';
			ticked = [];
		}
	);
	const askable = $derived(others.filter((one) => one.approval_status === 'none'));
	const together = $derived(askable.filter((one) => ticked.includes(one.id)));
	const amounts = (rows: readonly { readonly bill_amount: string | null }[]) =>
		rows.flatMap(({ bill_amount }) => bill_amount ?? []);
	/** What the customer owes once this DO, those that go with it and those approved before are audited. */
	const needed = $derived(
		view.mode === 'create' || credit === null
			? null
			: creditNeeded(credit.credit_used, amounts([view.record, ...together, ...approved]))
	);
	const overLimit = $derived(
		view.mode !== 'create' &&
			[view.record, ...together].some(({ block_reasons }) => block_reasons?.includes('over_limit'))
	);
	/** The raise that would be asked for; none where a higher limit would not help, or the limit is not known. */
	const raise = $derived(
		view.mode === 'create' || credit === null || !overLimit
			? null
			: raiseToFit(credit, amounts([view.record, ...together, ...approved]))
	);
	const asks = $derived(raise === null ? 'one_time' : route);
	/** What was asked for no longer covers what the customer needs: Kingdee's write would refuse it. */
	const outgrown = $derived.by(() => {
		if (view.mode === 'create' || credit === null || needed === null) return false;
		const { approval_status, source_status, raise_from, raise_to } = view.record;
		if (approval_status !== 'approved' || source_status !== 'blocked') return false;
		if (raise_from == null || raise_to == null) return false;
		return !raiseAgreed(
			credit.credit_limit,
			needed,
			[{ raise_from, raise_to }, ...approved].flatMap((one) =>
				one.raise_from === null || one.raise_to === null
					? []
					: [{ raise_from: one.raise_from, raise_to: one.raise_to }]
			)
		);
	});
	const position = $derived.by(() => {
		if (!customer) return null;
		if (view.mode === 'create') return [];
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
					},
					view.record.source_status === 'blocked'
						? { label: ctx.t('component.credit_release_needed'), value: said(needed) }
						: {
								label: ctx.t('models.credit_snapshots.fields.credit_days'),
								value: snapshot?.credit_days == null ? '—' : String(snapshot.credit_days)
							}
				]
			}
		];
	});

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

	/** Approved, and Kingdee still holds it unaudited: it would not audit it, for lack of stock say. */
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
		if (view.mode === 'create' || !canRequest || askedAlready || save.pending) return;
		save.run(
			ctx.update.credit_releases([
				{
					target: { id: view.record.id, revision: view.record.revision },
					set: {
						approval_status: 'approved',
						route: asks,
						reason: reason.trim() || null,
						ageing_note: ageingNote.trim() || null
					}
				},
				...together.map(({ id, revision }) => ({
					target: { id, revision },
					set: {
						approval_status: 'approved' as const,
						route: asks,
						reason: reason.trim() || null
					}
				}))
			]),
			{
				saved: ctx.t('component.credit_release_submitted'),
				then: () => {
					route = 'one_time';
					ticked = [];
					reason = '';
				}
			}
		);
	}
</script>

<!-- the customer's credit in a row that keeps its place while it is read -->
{#snippet figures()}
	{#if customerReads && !customerError}
		<ReportTotals
			rows={position}
			labels={[
				ctx.t('models.credit_snapshots.fields.credit_limit'),
				ctx.t('models.credit_snapshots.fields.credit_used'),
				ctx.t('models.credit_snapshots.fields.credit_available'),
				ctx.t('component.credit_release_needed')
			]}
		/>
	{/if}
{/snippet}
{#snippet request()}
	{#if view.mode !== 'create'}
		{@const rec = view.record}
		<Stack gap="md">
			{#if kingdeeSummary && kingdeeSummary.state !== 'connected'}
				<p class="text-meta">{ctx.t('component.credit_release_kingdee_disconnected')}</p>
			{/if}
			{#if terms !== null && isAdvanceSettlement(terms)}
				<p class="text-meta">{ctx.t('component.credit_release_advance_hint', { terms })}</p>
			{/if}
			{@render figures()}
			{#if askable.length > 0}
				<Stack gap="xs">
					<span class="text-xs text-muted-foreground">
						{ctx.t('component.credit_release_together')}
					</span>
					{#each askable as one (one.id)}
						<div class="flex min-w-0 items-center gap-2">
							<Checkbox
								id="credit-release-with-{one.id}"
								checked={ticked.includes(one.id)}
								on_checked_change={(checked) => {
									ticked = checked ? [...ticked, one.id] : ticked.filter((id) => id !== one.id);
								}}
							/>
							<Label for="credit-release-with-{one.id}" class="min-w-0 flex-1 truncate">
								{one.bill_number}
							</Label>
							<span class="tabular-nums">
								{one.bill_amount === null ? '—' : money(one.bill_amount)}
							</span>
						</div>
					{/each}
				</Stack>
			{/if}
			<Stack gap="xs">
				{#if raise !== null}
					<SegmentedControl
						label={ctx.t('models.credit_releases.fields.route')}
						options={[
							{ value: 'one_time', label: ctx.t('models.credit_releases.fields.route.one_time') },
							{ value: 'permanent', label: ctx.t('models.credit_releases.fields.route.permanent') }
						]}
						value={asks}
						on_change={(next) => (route = next)}
					/>
				{/if}
				<p class="text-meta">
					{#if raise !== null && asks === 'permanent'}
						{ctx.t('component.credit_release_raise_hint', {
							from: money(raise.raise_from),
							to: money(raise.raise_to)
						})}
					{:else if credit !== null}
						{ctx.t('component.credit_release_once_hint', { limit: money(credit.credit_limit) })}
					{/if}
					{#if raise === null && customer}
						{ctx.t(overLimit ? 'errors.credit_limit_unknown' : 'errors.credit_raise_overdue_only')}
					{/if}
				</p>
			</Stack>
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
{/snippet}

{#snippet requestActions()}
	{@const idleLabel = ctx.t('component.credit_release_submit')}
	{@const pendingLabel = ctx.t('component.credit_release_submitting')}
	<Button disabled={save.pending} onclick={submitRelease}>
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
	<Button disabled={save.pending} onclick={auditAgain}>
		{ctx.t('component.credit_release_audit_again')}
	</Button>
{/snippet}
{#snippet creditTab()}
	{#if view.mode !== 'create'}
		<Stack gap="md">
			{#if account?.overdue}<div>
					<Badge variant="warning">{ctx.t('component.credit_release_ar_ageing_overdue')}</Badge>
				</div>{/if}
			{@render figures()}
			<!-- the customer's receivables by age, in a row that keeps its place while they are read -->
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
{#snippet approval()}
	{#if view.mode !== 'create'}<Inline><ReleaseApproval {ctx} row={view.record} /></Inline>{/if}
{/snippet}

<RecordShell
	{ctx}
	of="credit_releases"
	mode={view.mode}
	{...view.mode === 'create'
		? { values: view.values }
		: {
				id: view.record.id,
				lock: view.record.$approval
					? ctx.t('component.credit_release_waiting', { bill: view.record.bill_number })
					: ctx.t('component.readonly')
			}}
	{...canRequest && !askedAlready
		? { footer_actions: requestActions }
		: canAuditAgain
			? { footer_actions: auditActions }
			: {}}
	tabs={view.mode === 'create'
		? []
		: [
				{
					name: 'credit',
					icon: 'lucide:shield-check',
					title: ctx.t('section.credit'),
					body: creditTab
				}
			]}
>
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
		<Form
			{ctx}
			of="credit_releases"
			mode={view.mode === 'create' ? 'create' : 'view'}
			readonly
			{...view.mode === 'create'
				? { values: view.values }
				: { id: view.record.id, record: view.record }}
		>
			<Section first name="credit_release" icon="lucide:file-text" title={ctx.t('section.details')}>
				<Grid gap="md" minimum="compact">
					<Field {ctx} name="bill_number" />
					<Field {ctx} name="party" />
					<Field {ctx} name="order" />
					<Field {ctx} name="source_status" />
					<Field {ctx} name="approval_status" view={approval} />
					<Field {ctx} name="block_reasons" />
					<Field {ctx} name="bill_amount" />
					<Field {ctx} name="bill_on" />
					<Field {ctx} name="delivery" />
					{#if terms !== null}
						<FieldControl
							id="credit-release-terms"
							label={ctx.t('models.orders.fields.payment_terms')}
							readonly
						>
							{terms}
						</FieldControl>
					{/if}
				</Grid>
			</Section>
			{#if view.mode !== 'create' && view.record.approval_status !== 'none'}
				<Section name="release" icon="lucide:stamp" title={ctx.t('section.credit_release')}>
					<Grid gap="md" minimum="compact">
						<Field {ctx} name="route" />
						{#if view.record.route === 'permanent'}
							<Field {ctx} name="raise_from" />
							<Field {ctx} name="raise_to" />
						{/if}
						<Field {ctx} name="released_by" />
						<Field {ctx} name="released_at" />
						<Field {ctx} name="observed_at" />
						<Field {ctx} name="reason" wide />
						<Field {ctx} name="ageing_note" wide />
					</Grid>
				</Section>
			{/if}
		</Form>
		{#if view.mode !== 'create' && view.record.status === 'approved'}{@render figures()}{/if}
		{#if asking !== 'closed'}
			<!-- the request's own inputs sit beside the form, not in it: a readonly form's controls read as text -->
			<Section
				name="request"
				icon="lucide:stamp"
				title={ctx.t('component.credit_release_request')}
				collapsible={false}
			>
				{#if asking === 'may_not'}
					<p class="text-meta">{ctx.t('component.credit_release_not_yours')}</p>
				{:else if asking === 'reading'}
					<p class="text-meta">{customerError?.message ?? ctx.t('dashboard.loading')}</p>
				{:else if askedAlready}
					<p class="text-meta">{ctx.t('errors.credit_release_open_request')}</p>
				{:else}
					{@render request()}
				{/if}
			</Section>
		{/if}
	</Stack>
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
