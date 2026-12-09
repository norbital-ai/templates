<!--
@component
A new document: what it is, and its files. Creating it starts the reading, which the document itself then shows; several
documents at once are followed here.
-->
<script lang="ts">
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import { id_of } from '@norbital-ai/fuselage';
	import { file_ref, type PageContext } from '@norbital-ai/fuselage/page';
	import {
		EmptyState,
		FieldControl,
		FileInput,
		Picker,
		RecordShell,
		SegmentedControl,
		Table,
		open_record,
		use_act,
		type Value
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';
	import { SOURCE_FILE } from '../../../lib/source-file.js';

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const prefix = $props.id();
	const creating = use_act(ctx);

	let picked = $state<string | null>(null);
	let files = $state.raw<readonly FileRef[]>([]);
	let uploading = $state(false);
	let into = $state<'one' | 'each'>('one');
	let made = $state.raw<readonly Id<'documents'>[]>([]);

	const types = ctx.query({
		document_types: { where: { status: { eq: 'published' } }, fields: ['name'], limit: 2 }
	});
	/** The only kind of document there is needs no choosing. */
	const only = $derived(
		types.current?.document_types.rows.length === 1
			? types.current.document_types.rows[0]?.id
			: null
	);
	const type = $derived(
		Option.getOrNull(Schema.decodeUnknownOption(id_of('document_types'))(picked ?? only))
	);
	const isFile = Schema.is(
		Schema.Struct({ id: Schema.String, name: Schema.String, mime: Schema.String })
	);
	const chosen = (next: Value) =>
		[next].flat().flatMap((one) => (isFile(one) ? [file_ref(one)] : []));

	function create() {
		if (type === null || files.length === 0) return;
		const groups = into === 'each' ? files.map((file) => [file]) : [files];
		creating.run(
			ctx.act({
				'documents.create': groups.map((group) => ({
					document_type_id: type,
					sources: group.map((file) => ({ title: file.name, file }))
				}))
			}),
			{
				then: (outcome) => {
					if (outcome.kind !== 'committed') return;
					const ids = outcome.records.flatMap(({ model, id }) =>
						model === 'documents'
							? Option.toArray(Schema.decodeUnknownOption(id_of('documents'))(id))
							: []
					);
					const [first] = ids;
					if (ids.length === 1 && first !== undefined) open_record('documents', first);
					else made = ids;
				}
			}
		);
	}
</script>

<RecordShell
	{ctx}
	of="documents"
	mode="create"
	create={made.length > 0 || types.current?.document_types.rows.length === 0
		? false
		: {
				label: t('create.action'),
				disabled: type === null || files.length === 0 || uploading,
				pending: creating.pending,
				run: create
			}}
>
	{#if made.length > 0}
		<Table
			{ctx}
			of="documents"
			key="made"
			hidden_where={{ id: { in: [...made] } }}
			toolbar={{ title: t('create.reading', { count: made.length }), new: false, search: false }}
			columns={['title', 'status', 'issues', 'read_error']}
		/>
	{:else if types.current?.document_types.rows.length === 0}
		<EmptyState
			title={t('create.no_types')}
			hint={t('create.no_types_hint')}
			icon="file"
			size="fill"
		/>
	{:else}
		<Stack gap="md">
			<p class="text-meta">{t('create.hint')}</p>
			<Grid minimum="compact" align="start">
				<FieldControl
					id={`${prefix}-type`}
					label={t('models.documents.fields.document_type_id')}
					required
				>
					<Picker
						{ctx}
						of="document_types"
						id={`${prefix}-type`}
						where={{ status: { eq: 'published' } }}
						value={type}
						on_change={(next) => (picked = next)}
					/>
				</FieldControl>
				<FieldControl id={`${prefix}-files`} label={t('create.files')} required>
					<FileInput
						{ctx}
						id={`${prefix}-files`}
						name="source_files.file"
						kind={{ ...SOURCE_FILE, many: true }}
						value={[...files]}
						on_change={(next) => (files = chosen(next))}
						on_pending_change={(busy) => (uploading = busy)}
					/>
				</FieldControl>
			</Grid>
			{#if files.length > 1}
				<FieldControl id={`${prefix}-into`} label={t('create.into')}>
					<SegmentedControl
						label={t('create.into')}
						options={[
							{ value: 'one', label: t('create.into_one') },
							{ value: 'each', label: t('create.into_each', { count: files.length }) }
						]}
						value={into}
						on_change={(next) => (into = next)}
					/>
				</FieldControl>
			{/if}
		</Stack>
	{/if}
</RecordShell>
