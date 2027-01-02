<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Form,
		Icon,
		RecordShell,
		label,
		use_act,
		type RecordAction,
		type RecordSection
	} from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import SourceDocument from '../../../../lib/SourceDocument.svelte';
	import { missingAdviceFields } from '../../../../service/charges/+service.ts';
	import { decodeNotes } from '../../../../service/notes/+service.ts';
	import { readAgain } from '../../../../lib/reading.js';
	import { adviceChecks } from '../../../../service/treasury/+service.ts';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'bank_document'>; ctx: ModelPageContext<'bank_document'> } = $props();
	const t = ctx.t;
	const record = $derived(view.mode === 'create' ? null : view.record);
	const adminCtx = $derived(ctx.for('admin'));
	const upload: readonly RecordSection[] = [
		{ name: 'advice', icon: 'lucide:file-text', title: t('app.advices.title'), fields: ['file'] }
	];
	const sections: readonly RecordSection[] = [
		{
			name: 'advice',
			icon: 'lucide:file-text',
			title: t('app.advices.title'),
			fields: ['doc_type', 'bank', 'drawdown', 'file']
		},
		{
			name: 'figures',
			icon: 'lucide:calculator',
			title: t('app.advices.figures'),
			fields: ['extracted']
		},
		{
			name: 'details',
			icon: 'lucide:list',
			title: t('app.advices.details'),
			default_open: false,
			fields: ['advice_reference', 'advice_date']
		}
	];
	const line = $derived.by(() => {
		const id = record?.drawdown ?? null;
		return id === null
			? null
			: ctx.query.drawdown({
					name: 'default',
					where: { id: { eq: id } },
					limit: 1,
					omit: ['supplier', 'converted_from', 'charges', 'invoices', 'documents', 'financings']
				});
	});
	const terms = $derived(line?.current?.rows[0]);
	const checks = $derived.by(() => {
		const ext = record?.extracted;
		if (record == null || ext == null || ext.doc_type === 'other') return [];
		return adviceChecks(
			{
				doc_type: record.doc_type,
				principal: ext.principal ?? null,
				interest_rate_pct: ext.interest_rate_pct ?? null,
				interest_amount: ext.interest_amount ?? null,
				interest_days: ext.interest_days ?? null,
				start_date: ext.start_date ?? null,
				due_date: ext.due_date ?? null,
				total_debited: ext.total_debited ?? null,
				charges: ext.charges ?? []
			},
			terms?.day_count_basis ?? 'actual_360',
			terms?.facility?.interest_rounding ?? 'nearest_cent'
		);
	});
	const missing = $derived(
		record == null ? [] : missingAdviceFields(record.doc_type, record.extracted)
	);
	const readNotes = $derived(decodeNotes(record?.read_note, t));
	const subject = $derived(record?.id ?? null);
	const runWhere = $derived(subject === null ? {} : { input: { eq: { advice: [subject] } } });
	const act = use_act(ctx);
	const mayRead = $derived(view.mode !== 'create' && view.capabilities?.update.allowed === true);
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (
			record === null ||
			!mayRead ||
			(record.read_status !== 'uploaded' && record.read_status !== 'checked')
		) {
			return [];
		}
		const doc = record;
		return [
			{
				key: 'read_again',
				icon: 'lucide:refresh-cw',
				label: t('app.reading.again'),
				disabled: act.pending,
				run: () => {
					readAgain(ctx, act, { ...doc, model: 'bank_document' });
				}
			}
		];
	});
</script>

{#snippet arithmetic()}
	<Stack gap="sm">
		{#each readNotes as note, index (index)}
			<Alert.Root variant="warning">
				<Alert.Description>{note}</Alert.Description>
			</Alert.Root>
		{/each}
		{#if missing.length > 0}
			<Alert.Root variant="warning">
				<Alert.Description>
					{t('app.advices.missing', {
						figures: missing.map((figure) => label(ctx, 'bank_document', figure)).join(', ')
					})}
				</Alert.Description>
			</Alert.Root>
		{:else if checks.length === 0}<p class="text-meta">{t('app.advices.no_checks')}</p>{/if}
		{#each checks as c (c.key)}
			<Alert.Root variant={c.ok ? 'default' : 'warning'}>
				<Alert.Description>
					<Inline gap="xs" align="start">
						<Icon
							name={c.ok ? 'lucide:check' : 'lucide:triangle-alert'}
							class="relative top-0.5 size-4 shrink-0"
						/>
						<span class="min-w-0 flex-1">{t(c.key, c.values)}</span>
					</Inline>
				</Alert.Description>
			</Alert.Root>
		{/each}
	</Stack>
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="bank_document"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={['file']}
		sections={upload}
		footer={t('app.advices.upload_hint')}
	/>
{:else}
	<RecordShell
		{ctx}
		of="bank_document"
		id={record.id}
		subtitle={['doc_type', 'advice_date', 'read_status']}
		footer={t(
			record.read_status === 'uploaded'
				? 'app.advices.read_hint'
				: record.drawdown === null
					? 'app.advices.link_hint'
					: 'app.advices.review_hint'
		)}
		record_actions={recordActions}
		{...adminCtx !== null
			? { runs: [{ ctx: adminCtx, automation: 'bank_document_read', limit: 20, where: runWhere }] }
			: {}}
	>
		{#snippet children(shown)}
			{#if shown.mode !== 'create'}
				<SourceDocument
					{ctx}
					model="bank_document"
					title={t('app.advices.figures')}
					sources={[
						{
							id: shown.record.id,
							name: shown.record.file.name,
							body: shown.record.file,
							printed: shown.record.printed
						}
					]}
					reading={shown.record.read_status}
					again={mayRead ? { ...shown.record, model: 'bank_document' } : null}
				>
					<Form
						{ctx}
						of="bank_document"
						id={shown.record.id}
						record={shown.record}
						mode={shown.mode === 'view' ? 'view' : 'update'}
						fields={[
							'doc_type',
							'bank',
							'drawdown',
							'file',
							'extracted',
							'advice_reference',
							'advice_date'
						]}
						{sections}
					/>
					{@render arithmetic()}
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
