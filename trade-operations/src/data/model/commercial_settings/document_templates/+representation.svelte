<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Combobox,
		create_values,
		Field,
		Form,
		RecordShell,
		Section,
		Textarea,
		type FieldEditor,
		type InsertOf,
		type RecordAction,
		use_enum_text
	} from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { newestFirst } from '../../../../lib/order-document/order-document.js';
	import { reviseTemplate } from '../../../../lib/order-document/revise.js';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'document_templates'>;
		ctx: ModelPageContext<'document_templates'>;
	} = $props();
	const words = use_enum_text(() => ctx);
	const editCtx = $derived(
		ctx.with({ query: { document_templates: 'default' }, create: ['document_templates'] })
	);
	const published = $derived(view.mode !== 'create' && view.record.status === 'published');
	// a revision opened from the documents page carries what orders print now: fixed, not asked
	const preset = create_values<InsertOf<'document_templates'>>();
	const values: Partial<InsertOf<'document_templates'>> = $derived(
		view.mode === 'create' ? { ...preset, ...view.values } : {}
	);
	const drafts = $derived(
		editCtx !== null && view.mode !== 'create' && published
			? editCtx.query.document_templates({
					name: 'default',
					where: {
						kind: { eq: view.record.kind },
						locale: { eq: view.record.locale },
						status: { eq: 'draft' }
					},
					limit: 100
				})
			: null
	);
	// what orders print now is never edited: its next version is, the draft already begun or a new one from it
	const recordActions = $derived<readonly RecordAction[]>(
		editCtx !== null && view.mode !== 'create' && published
			? [
					{
						key: 'revise',
						icon: 'lucide:file-pen-line',
						label: ctx.t('settings.documents.revise'),
						disabled: !drafts?.current,
						run: () => {
							const draft = [...(drafts?.current?.rows ?? [])].sort(newestFirst)[0];
							if (draft) editCtx.open('document_templates', draft.id);
							else reviseTemplate(editCtx, view.record.kind, view.record.locale, view.record);
						}
					}
				]
			: []
	);
</script>

{#snippet longText(field: FieldEditor)}
	<Textarea
		id={field.id}
		value={typeof field.value === 'string' ? field.value : ''}
		rows={10}
		disabled={field.disabled}
		aria-invalid={Boolean(field.error)}
		oninput={(event) => field.on_change(event.currentTarget.value)}
	/>
{/snippet}
<!-- a state moves along its edges: the stored state and the moves out of it -->
{#snippet statusMoves(field: FieldEditor)}
	{@const from = view.mode === 'create' ? '' : view.record.status}
	<Combobox
		options={[
			from,
			...(field.kind.kind === 'state' ? (field.kind.states[from]?.to ?? []) : [])
		].map((s) => ({ value: s, label: words(s, 'status') }))}
		value={String(field.value)}
		disabled={field.disabled}
		on_change={(s) => s !== null && field.on_change(s)}
	/>
{/snippet}
<!-- a published layout is locked by the model's own constraint -->
<RecordShell
	{ctx}
	of={view.model}
	mode={view.mode}
	{...view.mode === 'create' ? { values } : { id: view.record.id }}
	record_actions={recordActions}
	on_done={(o) => {
		if (view.mode !== 'create' || o.kind !== 'committed' || !o.records[0]) return;
		ctx.open('document_templates', o.records[0].id);
	}}
	subtitle={['kind', 'locale', 'version']}
>
	<Form
		{ctx}
		of={view.model}
		mode={view.mode}
		size="content"
		{...view.mode === 'create' ? { values } : { id: view.record.id, record: view.record }}
	>
		<Section first name="template">
			<Grid gap="md" minimum="compact">
				{#if values.kind == null}<Field {ctx} name="kind" />{/if}
				{#if values.locale == null}<Field {ctx} name="locale" />{/if}
				<Field {ctx} name="title" />
				{#if view.mode === 'create'}<Field {ctx} name="status" />
				{:else}<Field {ctx} name="status" editor={statusMoves} />{/if}
				<Field {ctx} name="body" wide editor={longText} />
				<Field {ctx} name="print_layout" wide />
				<Field {ctx} name="letterhead" wide />
				<Field {ctx} name="contract_stamp" wide />
			</Grid>
			{#if !published}<p class="text-sm text-muted-foreground">
					{ctx.t('component.template_help')} <code>{'{agreement}'}</code> ·
					<code>{'{reference}'}</code>
					· <code>{'{title}'}</code> · <code>{'{version}'}</code>
				</p>
				<p class="text-sm text-muted-foreground">
					{ctx.t('component.print_layout_help')}
				</p>{/if}
		</Section>
	</Form>
</RecordShell>
