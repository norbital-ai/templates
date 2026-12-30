<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Form,
		RecordShell,
		Table,
		use_act,
		type RecordAction,
		type RecordSection
	} from '@norbital-ai/ui';
	import SourceDocument from '../../../lib/SourceDocument.svelte';
	import { decodeNotes } from '../../../service/notes/+service.ts';
	import { readAgain } from '../../../lib/reading.js';
	import CompareTab from './CompareTab.svelte';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'fx_proposal'>; ctx: ModelPageContext<'fx_proposal'> } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	const compareCtx = $derived(ctx.for('treasury', 'finance', 'viewer'));
	const sections: readonly RecordSection[] = [
		{
			name: 'proposal',
			icon: 'lucide:lightbulb',
			title: t('fx.proposal'),
			fields: ['title', 'bank', 'text', 'file']
		}
	];
	const record = $derived(view.mode === 'create' ? null : view.record);
	const act = use_act(ctx);
	const mayRead = $derived(view.mode !== 'create' && view.capabilities?.update.allowed === true);
	const readAlternatives = $derived(
		record === null
			? null
			: ctx.query.fx_deal({
					name: 'alternative',
					where: { proposal: { eq: record.id } },
					limit: 100
				})
	);
	const alternativesList = $derived(readAlternatives?.current?.rows ?? []);
	const readHint = $derived(decodeNotes(record?.read_note, t).join(' · '));
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (record === null || !mayRead || record.read_status === 'failed') return [];
		const proposal = record;
		return [
			{
				key: 'read_again',
				icon: 'lucide:refresh-cw',
				label: t('app.reading.again'),
				disabled: act.pending,
				run: () => {
					readAgain(ctx, act, { ...proposal, model: 'fx_proposal' });
				}
			}
		];
	});
</script>

{#snippet alternativesTab()}
	<Table
		{ctx}
		of={alternativesList.map((d) => ({
			id: d.id,
			name: d.notes ?? '—',
			pair: d.pair,
			structure: t(`models.fx_deal.fields.structure.${d.structure}`),
			side: d.side === null ? '—' : t(`models.fx_deal.fields.side.${d.side}`),
			strike: d.strike,
			knock_out: d.knock_out,
			target: d.target,
			status: t(`models.fx_deal.fields.status.${d.status}`)
		}))}
		controlled
		embedded
		columns={[
			{ field: 'name', label: t('fx.alternative') },
			{ field: 'pair', label: t('fx.pair') },
			{ field: 'structure', label: t('fx.structure') },
			{ field: 'side', label: t('fx.side') },
			{ field: 'strike', label: t('fx.strike'), align: 'end' },
			{ field: 'knock_out', label: t('fx.knock_out'), align: 'end' },
			{ field: 'target', label: t('fx.target'), align: 'end' },
			{ field: 'status', label: t('fx.status') }
		]}
		on_open={(row) => ctx.open('fx_deal', row.id)}
	/>
{/snippet}

{#snippet comparison()}
	{#if record !== null && compareCtx !== null}
		<CompareTab ctx={compareCtx} proposalId={record.id} today={day.today} />
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="fx_proposal"
		{sections}
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={['bank', 'text', 'file']}
		footer={t('fx.proposal_hint')}
	/>
{:else}
	<RecordShell
		{ctx}
		of="fx_proposal"
		id={record.id}
		subtitle={['bank', 'read_status']}
		record_actions={recordActions}
		{...record.read_status !== 'checked' || readHint === '' ? {} : { hint: readHint }}
		tabs={[
			{
				name: 'alternatives',
				title: t('fx.alternatives'),
				icon: 'lucide:layers',
				...(alternativesList.length > 0 ? { count: alternativesList.length } : {}),
				body: alternativesTab
			},
			{
				name: 'compare',
				title: t('fx.compare'),
				icon: 'lucide:columns-3',
				body: comparison
			}
		]}
	>
		{#snippet children(shown)}
			{#if shown.mode !== 'create'}
				{@const body = shown.record.file ?? shown.record.text}
				<SourceDocument
					{ctx}
					model="fx_proposal"
					title={t('fx.proposal')}
					sources={body === null
						? []
						: [
								{
									id: shown.record.id,
									name: shown.record.file?.name ?? t('fx.proposal'),
									body,
									printed: shown.record.printed
								}
							]}
					reading={shown.record.read_status}
					again={mayRead ? { ...shown.record, model: 'fx_proposal' } : null}
				>
					<Form
						{ctx}
						of="fx_proposal"
						id={shown.record.id}
						record={shown.record}
						mode={shown.mode === 'view' ? 'view' : 'update'}
						fields={['title', 'bank', 'text', 'file']}
						{sections}
					/>
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
