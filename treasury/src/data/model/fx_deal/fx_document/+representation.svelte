<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Form,
		RecordShell,
		use_act,
		type RecordAction,
		type RecordSection
	} from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import SourceDocument from '../../../../lib/SourceDocument.svelte';
	import { decodeNotes } from '../../../../service/notes/+service.ts';
	import { readAgain } from '../../../../lib/reading.js';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'fx_document'>; ctx: ModelPageContext<'fx_document'> } = $props();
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
			fields: ['extracted'],
			default_open: false
		}
	];
	const readNotes = $derived(decodeNotes(record?.read_note, t));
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
					readAgain(ctx, act, { ...doc, model: 'fx_document' });
				}
			}
		];
	});
</script>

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
		subtitle={['kind', 'trade_date', 'read_status']}
		footer={t(record.read_status === 'checked' ? 'fx.unmatched_hint' : 'fx.document_hint')}
		record_actions={recordActions}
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
					<Stack gap="sm">
						{#each readNotes as note, index (index)}
							<Alert.Root variant="warning">
								<Alert.Description>{note}</Alert.Description>
							</Alert.Root>
						{/each}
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
								'extracted'
							]}
							{sections}
						/>
					</Stack>
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
