<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Combobox,
		create_values,
		Field,
		Form,
		open_record,
		RecordShell,
		Section,
		Textarea,
		type FieldEditor,
		type InsertOf,
		type RecordView,
		use_enum_text
	} from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { newestFirst } from '../../../../lib/order-document/order-document.js';
	import { reviseTemplate } from '../../../../lib/order-document/revise.js';
	let {
		view,
		ctx
	}: {
		view: RecordView<'document_templates'>;
		ctx: PageContext;
	} = $props();
	const words = use_enum_text(() => ctx);
	const published = $derived(view.mode !== 'create' && view.record.status === 'published');
	// a revision opened from the documents page (`open_record`) carries what orders print now: fixed, not asked
	const preset = create_values<InsertOf<'document_templates'>>();
	const values: Partial<InsertOf<'document_templates'>> = $derived(
		view.mode === 'create' ? { ...preset, ...view.values } : {}
	);
	const drafts = $derived(
		view.mode !== 'create' && published
			? ctx.query({
					document_templates: {
						where: {
							kind: { eq: view.record.kind },
							locale: { eq: view.record.locale },
							status: { eq: 'draft' }
						},
						fields: ['version'],
						limit: 100
					}
				})
			: null
	);
	let added = $state(0);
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
<!-- what orders print now is never edited: its next version is, the draft already begun or a new one from it -->
{#snippet revision()}
	<Button
		variant="outline"
		disabled={!drafts?.current}
		onclick={() => {
			if (view.mode === 'create') return;
			const draft = [...(drafts?.current?.document_templates.rows ?? [])].sort(newestFirst)[0];
			if (draft) open_record('document_templates', draft.id);
			else reviseTemplate(view.record.kind, view.record.locale, view.record);
		}}
	>
		{ctx.t('settings.documents.revise')}
	</Button>
{/snippet}
<!-- a published layout is locked by the model's own constraint -->
{#key added}
	<RecordShell
		{ctx}
		of={view.model}
		mode={view.mode}
		{...view.mode === 'create' ? { values } : { id: view.record.id }}
		{...published ? { footer_actions: revision } : {}}
		on_done={(o) => {
			if (view.mode !== 'create' || o.kind !== 'committed' || !o.records[0]) return;
			// a create its opener scopes stays open for the next one
			if (Object.keys(values).length > 0) added++;
			else open_record(view.model, o.records[0].id);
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
					{#if values.title == null}<Field {ctx} name="title" />{/if}
					{#if values.layout == null}<Field {ctx} name="layout" />{/if}
					{#if view.mode === 'create'}<Field {ctx} name="status" />
					{:else}<Field {ctx} name="status" editor={statusMoves} />{/if}
					{#if values.body == null}<Field {ctx} name="body" wide editor={longText} />{/if}
					{#if values.print_layout == null}<Field {ctx} name="print_layout" wide />{/if}
					{#if values.print_fields == null}<Field {ctx} name="print_fields" wide />{/if}
					{#if values.letterhead == null}<Field {ctx} name="letterhead" wide />{/if}
					{#if values.contract_stamp == null}<Field {ctx} name="contract_stamp" wide />{/if}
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
	</RecordShell>{/key}
