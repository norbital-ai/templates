<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		Combobox,
		Field,
		FieldControl,
		Form,
		Input,
		RecordShell,
		Section,
		Textarea,
		format,
		use_act,
		type RecordView
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import { isAdvanceSettlement } from '../../../lib/credit-release.js';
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

	const commercial = $derived(ctx.catalog?.credit_releases?.output === undefined);
	const day = ctx.clock('day');
	const isCrc = $derived(ctx.policies.includes('crc'));
	const kingdeeRead = $derived(
		ctx.catalog?.sys_integration ? ctx.query(kingdeeIntegrationRead) : null
	);
	const owing = $derived(
		view.mode !== 'create' && commercial && ctx.catalog?.account_entries
			? ctx.query(accountsRead('sales', day.today, view.record.party))
			: null
	);
	const account = $derived.by(() => {
		if (view.mode === 'create' || !owing?.current) return null;
		const { currency } = view.record;
		const accounts = agedAccounts(agedEntries(owing.current.account_entries.rows, day.today));
		return accounts.find((one) => one.currency === currency) ?? accounts[0] ?? null;
	});
	const kingdeeSummary = $derived.by(() => {
		const rows = kingdeeRead?.current?.sys_integration.rows;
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
							? commercial && rec.proposed_limit != null
								? ctx.t(
										written
											? 'component.credit_release_kis_permanent_sent'
											: 'component.credit_release_kis_permanent',
										{
											bill: rec.bill_number,
											limit: format({ kind: 'money' }, rec.proposed_limit, {
												locale: ctx.locale,
												currency: rec.currency
											})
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
			standing
		].filter((notice) => notice !== null);
	});
	const canRequest = $derived(
		view.mode !== 'create' &&
			view.record.source_status === 'blocked' &&
			view.record.approval_status === 'none' &&
			!view.record.$approval &&
			Boolean(ctx.catalog?.credit_releases?.update)
	);
	// an approved release changes the limit in Kingdee itself, or someone does it there
	const written = $derived(
		kingdeeSummary?.state === 'connected' && kingdeeSummary.directCreditWrite
	);
	const save = use_act(ctx);

	let route = $state<'one_time' | 'permanent'>('one_time');
	let proposedLimit = $state('');
	let reason = $state('');
	let ageingNote = $state('');
	let noteFor: string | null = null;
	watch(
		() => (view.mode === 'create' ? null : `${view.record.id}:${view.record.revision}`),
		(key) => {
			if (key === null || key === noteFor || view.mode === 'create') return;
			noteFor = key;
			ageingNote = view.record.ageing_note ?? '';
		}
	);

	function saveAgeingNote() {
		if (view.mode === 'create' || !canRequest || !isCrc || save.pending) return;
		save.run(
			ctx.act({
				'credit_releases.update': [
					{
						target: { id: view.record.id, revision: view.record.revision },
						set: { ageing_note: ageingNote.trim() || null }
					}
				]
			}),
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
			ctx.act({
				'credit_releases.update': [
					{
						target: { id: view.record.id, revision: view.record.revision },
						set: { audit_asked_at: ctx.clock('minute').now }
					}
				]
			}),
			{ saved: ctx.t('component.credit_release_audit_asked') }
		);
	}

	function submitRelease() {
		if (view.mode === 'create' || !canRequest || save.pending) return;
		save.run(
			ctx.act({
				'credit_releases.update': [
					{
						target: { id: view.record.id, revision: view.record.revision },
						set: {
							approval_status: 'approved',
							route,
							proposed_limit: route === 'permanent' ? proposedLimit.trim() || null : null,
							reason: reason.trim() || null,
							ageing_note: ageingNote.trim() || null
						}
					}
				]
			}),
			{
				saved: ctx.t('component.credit_release_submitted'),
				then: () => {
					route = 'one_time';
					proposedLimit = '';
					reason = '';
				}
			}
		);
	}
</script>

{#snippet request()}
	{#if view.mode !== 'create'}
		{@const rec = view.record}
		<Stack gap="md">
			{#if kingdeeSummary && kingdeeSummary.state !== 'connected'}
				<p class="text-meta">{ctx.t('component.credit_release_kingdee_disconnected')}</p>
			{/if}
			{#if isAdvanceSettlement(rec.settlement_name)}
				<p class="text-meta">
					{ctx.t('component.credit_release_advance_hint', {
						terms: rec.settlement_name ?? ''
					})}
				</p>
			{/if}
			<Grid gap="md" minimum="compact">
				<FieldControl
					id="credit-release-route"
					label={ctx.t('models.credit_releases.fields.route')}
				>
					<Combobox
						id="credit-release-route"
						value={route}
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
						on_change={(value) => {
							if (value === 'one_time' || value === 'permanent') route = value;
						}}
					/>
				</FieldControl>
				{#if route === 'permanent'}
					<FieldControl
						id="credit-release-proposed-limit"
						label={ctx.t('models.credit_releases.fields.proposed_limit')}
					>
						<Input
							id="credit-release-proposed-limit"
							inputmode="decimal"
							bind:value={proposedLimit}
						/>
					</FieldControl>
				{/if}
			</Grid>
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
	{#if isCrc}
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
		<Form {ctx} of="credit_releases" mode="view" readonly id={view.record.id} record={view.record}>
			<Stack gap="md">
				{#if account?.overdue}<div>
						<Badge variant="warning">{ctx.t('component.credit_release_ar_ageing_overdue')}</Badge>
					</div>{/if}
				<Grid gap="md" minimum="compact">
					<Field {ctx} name="credit_limit" />
					<Field {ctx} name="credit_used" />
					<Field {ctx} name="credit_days" />
					<Field {ctx} name="oldest_overdue_bill" />
				</Grid>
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
		</Form>
	{/if}
{/snippet}
{#snippet approval()}
	{#if view.mode !== 'create'}<ReleaseApproval {ctx} row={view.record} />{/if}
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
	{...canRequest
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
			<Section first name="credit_release">
				<Grid gap="md" minimum="compact">
					<Field {ctx} name="bill_number" />
					<Field {ctx} name="party" />
					<Field {ctx} name="order" />
					<Field {ctx} name="source_status" />
					<Field {ctx} name="approval_status" view={approval} />
					<Field {ctx} name="block_reasons" />
					<Field {ctx} name="bill_amount" />
					<Field {ctx} name="bill_on" />
					<Field {ctx} name="over_limit" />
					<Field {ctx} name="overdue_days" />
					<Field {ctx} name="delivery" />
					<Field {ctx} name="settlement_name" />
				</Grid>
			</Section>
			{#if view.mode !== 'create' && view.record.approval_status !== 'none'}
				<Section name="release" icon="lucide:stamp" title={ctx.t('section.credit_release')}>
					<Grid gap="md" minimum="compact">
						<Field {ctx} name="route" />
						<Field {ctx} name="proposed_limit" />
						<Field {ctx} name="released_by" />
						<Field {ctx} name="released_at" />
						<Field {ctx} name="observed_at" />
						<Field {ctx} name="reason" wide />
						<Field {ctx} name="ageing_note" wide />
					</Grid>
				</Section>
			{/if}
		</Form>
		{#if canRequest}
			<!-- the request's own inputs sit beside the form, not in it: a readonly form's controls read as text -->
			<Section
				name="request"
				icon="lucide:stamp"
				title={ctx.t('component.credit_release_request')}
				collapsible={false}
			>
				{@render request()}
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
