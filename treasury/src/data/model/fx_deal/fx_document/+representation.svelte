<script lang="ts">
	/**
	 * One hedge document: uploading asks only for the file; the reader fills its kind, bank, reference and trade date
	 * and keeps it with its deal (or makes the deal to confirm). The PDF sits beside what was read.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Form,
		Icon,
		RecordShell,
		use_act,
		type RecordSection,
		type RecordView
	} from '@norbital-ai/ui';
	import SourceDocument from '../../../../lib/SourceDocument.svelte';
	import { readAgain } from '../../../../lib/reading.js';
	let { view, ctx }: { view: RecordView<'fx_document'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode === 'create' ? null : view.record);
	const upload: readonly RecordSection[] = [
		{ name: 'document', icon: 'lucide:file-text', title: t('fx.document'), fields: ['file'] }
	];
	const sections: readonly RecordSection[] = [
		{
			name: 'document',
			icon: 'lucide:file-text',
			title: t('fx.document'),
			fields: ['kind', 'bank', 'deal', 'bank_reference', 'trade_date', 'signed', 'file']
		},
		{
			name: 'reading',
			icon: 'lucide:scan-text',
			title: t('fx.reading'),
			fields: ['read_status', 'read_note', 'extracted']
		}
	];
	const act = use_act(ctx);
	const mayRead = $derived(view.mode !== 'create' && view.capabilities?.update.allowed === true);
</script>

{#snippet next()}
	{#if record !== null && mayRead && (record.read_status === 'uploaded' || record.read_status === 'checked')}
		{@const doc = record}
		<Button
			variant="outline"
			disabled={act.pending}
			onclick={() => readAgain(ctx, act, { ...doc, model: 'fx_document' })}
		>
			<Icon name="lucide:refresh-cw" class="size-4" />
			{t('app.reading.again')}
		</Button>
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="fx_document"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={['file']}
		sections={upload}
		footer={t('fx.upload_hint')}
	/>
{:else}
	<RecordShell
		{ctx}
		of="fx_document"
		id={record.id}
		subtitle={['kind', 'trade_date']}
		footer={t(record.read_status === 'checked' ? 'fx.unmatched_hint' : 'fx.document_hint')}
		footer_actions={next}
	>
		{#snippet children(shown)}
			{#if shown.mode !== 'create'}
				<SourceDocument
					{ctx}
					model="fx_document"
					title={t('fx.reading')}
					sources={[
						{
							id: shown.record.id,
							name: shown.record.file.name,
							body: shown.record.file,
							printed: shown.record.printed
						}
					]}
					reading={shown.record.read_status}
					again={mayRead ? { ...shown.record, model: 'fx_document' } : null}
				>
					<Form
						{ctx}
						of="fx_document"
						id={shown.record.id}
						record={shown.record}
						mode={shown.mode === 'view' ? 'view' : 'update'}
						fields={[
							'kind',
							'bank',
							'deal',
							'bank_reference',
							'trade_date',
							'signed',
							'file',
							'read_status',
							'read_note',
							'extracted'
						]}
						{sections}
					/>
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
