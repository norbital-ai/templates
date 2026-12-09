<script lang="ts">
	/**
	 * Starting a record from the documents it is read from: choose them, then Create, which opens it while they are
	 * read. One without its documents yet is filled in by hand.
	 */
	import type { FileRef } from '@norbital-ai/fuselage';
	import { file_ref, type PageContext } from '@norbital-ai/fuselage/page';
	import {
		FieldControl,
		FileInput,
		RecordShell,
		SegmentedControl,
		open_record,
		use_act,
		type RecordSection,
		type Value
	} from '@norbital-ai/ui';
	import { Schema } from 'effect';

	type Made = {
		readonly kind: string;
		readonly records?: readonly { readonly model: string; readonly id: string }[];
	};
	let {
		ctx,
		of,
		field,
		many,
		hint,
		values,
		sections,
		create
	}: {
		ctx: PageContext;
		of: 'purchase_order' | 'facility_form';
		/** The file field its documents are stored in. */
		field: 'po_document.file' | 'facility_attachment.file';
		many: boolean;
		hint: string;
		values: { readonly [field: string]: Value };
		sections: readonly RecordSection[];
		/** Creates the record from its files, and hands what was made to `opened`. */
		create(
			act: ReturnType<typeof use_act>,
			files: readonly FileRef[],
			opened: (outcome: Made) => void
		): void;
	} = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	let from = $state<'document' | 'hand'>('document');
	let files = $state.raw<readonly FileRef[]>([]);
	let uploading = $state(false);
	const opened = ({ kind, records }: Made) => {
		const made = records?.find((one) => one.model === of);
		if (kind === 'committed' && made !== undefined) open_record(of, made.id);
	};
	const DOCUMENT = {
		kind: 'file',
		accept: ['application/pdf', 'image/jpeg', 'image/png'],
		max: '10MiB'
	} as const;
	const DOCUMENTS = { ...DOCUMENT, many: true } as const;
	const isFile = Schema.is(
		Schema.Struct({ id: Schema.String, name: Schema.String, mime: Schema.String })
	);
</script>

{#snippet how()}
	<SegmentedControl
		label={t('app.upload.how')}
		options={[
			{ value: 'document', label: t('app.upload.document') },
			{ value: 'hand', label: t('app.upload.hand') }
		]}
		value={from}
		on_change={(next) => (from = next)}
	/>
{/snippet}

{#if from === 'document'}
	<RecordShell
		{ctx}
		{of}
		mode="create"
		{values}
		actions={how}
		footer={hint}
		create={{
			label: t('app.upload.create'),
			disabled: files.length === 0 || uploading,
			pending: act.pending,
			run: () => create(act, files, opened)
		}}
	>
		<FieldControl id="upload-start" label={t('app.reading.document')} required>
			<FileInput
				{ctx}
				id="upload-start"
				name={field}
				kind={many ? DOCUMENTS : DOCUMENT}
				value={many ? [...files] : (files[0] ?? null)}
				on_change={(next) =>
					(files = [next].flat().flatMap((one) => (isFile(one) ? [file_ref(one)] : [])))}
				on_pending_change={(pending) => (uploading = pending)}
			/>
		</FieldControl>
	</RecordShell>
{:else}
	<RecordShell {ctx} {of} mode="create" {values} {sections} actions={how} />
{/if}
