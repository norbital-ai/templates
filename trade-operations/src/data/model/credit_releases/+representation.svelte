<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal } from 'effect';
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
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import { isAdvanceSettlement } from '../../../lib/credit-release.js';
	import {
		agingSummary,
		estimateAging,
		receivablesDetails,
		recentReceivablesRead,
		recentSnapshots
	} from '../../../lib/reports.js';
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
	const partyRead = $derived(
		view.mode !== 'create' && ctx.catalog?.parties
			? ctx.query({
					parties: {
						where: { id: { eq: view.record.party } },
						fields: ['external_code', 'name'],
						limit: 1
					}
				})
			: null
	);
	const recentReceivables = $derived(
		view.mode !== 'create' && commercial && ctx.catalog?.source_receivables
			? ctx.query(recentReceivablesRead)
			: null
	);
	const partyAging = $derived.by(() => {
		if (view.mode === 'create') return null;
		const partyCode = partyRead?.current?.parties.rows[0]?.external_code;
		const recAnswer = recentReceivables?.current?.source_receivables;
		if (!partyCode || !recAnswer || recAnswer.next) return null;
		const sourceId = view.record.source;
		const sourceRows = recAnswer.rows.filter((r) => r.source?.id === sourceId);
		if (!sourceRows.length) return null;
		const snapshots = recentSnapshots(sourceRows, [sourceId], day.today);
		if (!snapshots?.length) return null;
		const details = receivablesDetails(snapshots, day.today).filter(
			(row) => row.party === partyCode && row.ledger === sourceId
		);
		if (!details.length) return null;
		const summaries = agingSummary(estimateAging(details));
		return summaries.find((s) => s.currency === view.record.currency) ?? summaries[0] ?? null;
	});
	const nonZeroAmount = (value: string | null | undefined) =>
		value != null && !BigDecimal.isZero(BigDecimal.fromStringUnsafe(value));
	const hasOverdueAging = $derived.by(() => {
		if (!partyAging) return false;
		return (['1_30', '31_60', '61_90', 'over_90'] as const).some((bucket) =>
			BigDecimal.isPositive(BigDecimal.fromStringUnsafe(partyAging[bucket]))
		);
	});
	const kingdeeSummary = $derived.by(() => {
		const rows = kingdeeRead?.current?.sys_integration.rows;
		if (!rows) return null;
		const sourceId = view.mode !== 'create' ? view.record.source : null;
		const matched = sourceId ? rows.filter((r) => r.id === sourceId) : rows;
		return workspaceKingdeeSummary(matched);
	});
	const agingLoading = $derived(
		recentReceivables !== null &&
			!recentReceivables.error &&
			(recentReceivables.current === undefined || partyRead?.current === undefined)
	);
	const agingBuckets = ['not_due', '1_30', '31_60', '61_90', 'over_90', 'unapplied'] as const;
	const agingFigures = $derived.by(() => {
		if (agingLoading) return null;
		if (!partyAging) return [];
		const { currency } = partyAging;
		return [
			{
				key: currency,
				figures: [
					...agingBuckets,
					...(['undated', 'unaged'] as const).filter((bucket) => nonZeroAmount(partyAging[bucket]))
				].map((bucket) => ({
					label: ctx.t(`reports.aging.${bucket}`),
					value: format({ kind: 'money' }, partyAging[bucket], { locale: ctx.locale, currency })
				}))
			}
		];
	});
	/** Where the release stands, in one notice: what failed or waits in Kingdee, then what it means. */
	const notices = $derived.by(() => {
		if (view.mode === 'create') return [];
		const rec = view.record;
		const sync = rec.$sync?.kingdee,
			restore = rec.$sync?.kingdee_restore;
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
										? 'component.credit_release_kis_temp_bump'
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
					: rec.status === 'superseded'
						? told(ctx.t('component.credit_release_superseded_notice', { bill: rec.bill_number }))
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
			restore?.status === 'failed'
				? bad(ctx.t('component.credit_release_not_restored', { reason: restore.message ?? '' }))
				: rec.temp_bump_restore && restore?.status === 'pending'
					? told(ctx.t('component.credit_release_restoring'))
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
	let syncedNoteFor = $state<string | null>(null);
	$effect(() => {
		if (view.mode === 'create') return;
		const key = `${view.record.id}:${view.record.revision}`;
		if (syncedNoteFor !== key) {
			syncedNoteFor = key;
			ageingNote = view.record.ageing_note ?? '';
		}
	});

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
	<Button disabled={save.pending} onclick={submitRelease}>
		{save.pending
			? ctx.t('component.credit_release_submitting')
			: ctx.t('component.credit_release_submit')}
	</Button>
	{#if isCrc}
		<Button variant="outline" disabled={save.pending} onclick={saveAgeingNote}>
			{ctx.t('component.credit_release_save_ageing_note')}
		</Button>
	{/if}
{/snippet}
{#snippet creditTab()}
	{#if view.mode !== 'create'}
		<Form {ctx} of="credit_releases" mode="view" readonly id={view.record.id} record={view.record}>
			<Stack gap="md">
				{#if hasOverdueAging}<div>
						<Badge variant="warning">{ctx.t('component.credit_release_ar_ageing_overdue')}</Badge>
					</div>{/if}
				<Grid gap="md" minimum="compact">
					<Field {ctx} name="credit_limit" />
					<Field {ctx} name="credit_used" />
					<Field {ctx} name="credit_days" />
					<Field {ctx} name="oldest_overdue_bill" />
				</Grid>
				<!-- the customer's receivables by age, in a row that keeps its place while they are read -->
				{#if recentReceivables && !recentReceivables.error}
					<Stack gap="xs">
						<span class="text-xs text-muted-foreground">
							{ctx.t('component.credit_release_ar_ageing')}
						</span>
						<ReportTotals
							rows={agingFigures}
							labels={agingBuckets.map((bucket) => ctx.t(`reports.aging.${bucket}`))}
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
	{...canRequest ? { footer_actions: requestActions } : {}}
	tabs={view.mode === 'create'
		? []
		: [{ name: 'credit', title: ctx.t('section.credit'), body: creditTab }]}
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
						<Field {ctx} name="temp_bump_amount" />
						<Field {ctx} name="temp_bump_days" />
						<Field {ctx} name="temp_bump_status" />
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
