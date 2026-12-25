<script lang="ts">
	/**
	 * One advice: uploading asks only for the PDF; the reader fills its type, bank, date, line and figures beside it
	 * (edit any the PDF shows differently, then Save), with the workspace's own arithmetic and native approval controls.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Button,
		Form,
		Icon,
		RecordShell,
		RunsFor,
		label,
		use_act,
		type RecordSection,
		type RecordView
	} from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import SourceDocument from '../../../../lib/SourceDocument.svelte';
	import { ADVICE_NEEDS } from '../../../../lib/charges.js';
	import { readAgain } from '../../../../lib/reading.js';
	import { adviceChecks } from '../../../../lib/treasury.js';
	let { view, ctx }: { view: RecordView<'bank_document'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode === 'create' ? null : view.record);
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
		},
		{
			name: 'reading',
			icon: 'lucide:scan-text',
			title: t('app.advices.reading'),
			fields: ['read_status', 'read_note']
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
	const checks = $derived(
		record?.extracted == null
			? []
			: adviceChecks(
					{
						doc_type: record.doc_type,
						principal: record.extracted.principal ?? null,
						interest_rate_pct: record.extracted.interest_rate_pct ?? null,
						interest_amount: record.extracted.interest_amount ?? null,
						interest_days: record.extracted.interest_days ?? null,
						start_date: record.extracted.start_date ?? null,
						due_date: record.extracted.due_date ?? null,
						total_debited: record.extracted.total_debited ?? null,
						charges: record.extracted.charges ?? []
					},
					terms?.day_count_basis ?? 'actual_360',
					terms?.facility?.interest_rounding ?? 'nearest_cent'
				)
	);
	/** What the advice does not print and its line needs: it waits here for a person to fill it in. */
	const missing = $derived.by(() => {
		const read = record?.extracted;
		return record == null || read == null
			? []
			: ADVICE_NEEDS[record.doc_type].filter((figure) => read[figure] == null);
	});
	const subject = $derived(record?.id ?? null);
	const runWhere = $derived(subject === null ? {} : { input: { eq: { advice: [subject] } } });
	const act = use_act(ctx);
	const mayRead = $derived(view.mode !== 'create' && view.capabilities?.update.allowed === true);
</script>

{#snippet arithmetic()}
	<Stack gap="sm">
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
					<Inline gap="xs" align="center">
						<Icon name={c.ok ? 'lucide:check' : 'lucide:triangle-alert'} class="size-4" />
						<span>{t(c.key, c.values)}</span>
					</Inline>
				</Alert.Description>
			</Alert.Root>
		{/each}
	</Stack>
{/snippet}

{#snippet next()}
	{#if record !== null && mayRead && (record.read_status === 'uploaded' || record.read_status === 'checked')}
		{@const doc = record}
		<Button
			variant="outline"
			disabled={act.pending}
			onclick={() => readAgain(ctx, act, { ...doc, model: 'bank_document' })}
		>
			<Icon name="lucide:refresh-cw" class="size-4" />
			{t('app.reading.again')}
		</Button>
	{/if}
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
		subtitle={['doc_type', 'advice_date']}
		footer={t(
			record.read_status === 'uploaded'
				? 'app.advices.read_hint'
				: record.drawdown === null
					? 'app.advices.link_hint'
					: 'app.advices.review_hint'
		)}
		footer_actions={next}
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
							'advice_date',
							'read_status',
							'read_note'
						]}
						{sections}
					/>
					{@render arithmetic()}
					{#if ctx.actor?.kind === 'member' && ctx.actor.admin}
						<RunsFor {ctx} automation="bank_document_read" limit={20} where={runWhere} />
					{/if}
					<RunsFor {ctx} automation="bank_document_apply" limit={20} where={runWhere} />
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
