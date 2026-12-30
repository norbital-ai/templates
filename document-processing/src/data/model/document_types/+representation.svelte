<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Combobox,
		Field,
		Form,
		RecordShell,
		Section,
		Textarea,
		use_act,
		type FieldEditor,
		type RecordAction,
		type Value
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';
	import { FIELD_TYPES, valuePaths } from '../../../service/document_type/+service.js';
	import ChecksEditor from './checks-editor.svelte';
	import SectionsEditor from './sections-editor.svelte';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'document_types'>; ctx: ModelPageContext<'document_types'> } =
		$props();
	const t = ctx.t;
	const act = use_act(ctx);
	const record = $derived(view.mode === 'create' ? null : view.record);
	const configCtx = $derived(ctx.for('configuration'));

	const lookupTables = $derived(
		configCtx === null
			? null
			: configCtx.query.lookup_tables({
					name: 'default',
					omit: ['description'],
					order_by: { name: 'asc' },
					limit: 500
				})
	);
	const tables = $derived(lookupTables?.current?.rows ?? []);
	const tableName = (key: string) => tables.find((table) => table.key === key)?.name ?? key;

	const text = Schema.optionalKey(Schema.NullOr(Schema.String));
	const severity = Schema.Literals(['error', 'warning']);
	const Sections = Schema.Array(
		Schema.Struct({
			key: text,
			title: Schema.String,
			repeats: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
			fields: Schema.Array(
				Schema.Struct({
					key: text,
					title: Schema.String,
					type: Schema.Literals(FIELD_TYPES),
					unit: text,
					choices: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
					required: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
					hint: text
				})
			)
		})
	);
	const Rules = Schema.Array(
		Schema.Struct({ name: Schema.String, formula: Schema.String, severity })
	);
	const Lookups = Schema.Array(
		Schema.Struct({
			name: Schema.String,
			value: Schema.String,
			table: Schema.String,
			code: Schema.String,
			compare: Schema.Literals(['listed', 'equal_to', 'at_most', 'at_least', 'within_percent']),
			attribute: text,
			percent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
			severity
		})
	);
	const Questions = Schema.Array(
		Schema.Struct({ name: Schema.String, question: Schema.String, severity })
	);
	const held = <A,>(schema: Schema.Decoder<readonly A[]>, value: Value) =>
		Option.getOrElse(Schema.decodeUnknownOption(schema)(value), (): readonly A[] => []);

	const named = (path: string) =>
		valuePaths(record?.sections ?? null).find((one) => one.path === path)?.field.title ?? path;

	const newVersion = (from: NonNullable<typeof record>, writer: PageContext<'configuration'>) =>
		act.run(
			writer.create.document_types([
				{
					key: from.key,
					name: from.name,
					sections: from.sections,
					named_by: from.named_by,
					guidance: from.guidance,
					rules: from.rules,
					lookups: from.lookups,
					semantic_checks: from.semantic_checks
				}
			]),
			{
				then: (outcome) => {
					if (outcome.kind !== 'committed') return;
					const created = outcome.records.find(({ model }) => model === 'document_types');
					if (created !== undefined) writer.open('document_types', created.id);
				}
			}
		);
	const publish = (draft: NonNullable<typeof record>, writer: PageContext<'configuration'>) =>
		act.run(
			writer.update.document_types([
				{ target: { id: draft.id, revision: draft.revision }, set: { status: 'published' } }
			]),
			{ saved: t('type.published') }
		);

	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (configCtx === null) return [];
		if (view.mode === 'view' && record?.status === 'draft') {
			return [
				{
					key: 'publish',
					icon: 'lucide:circle-check',
					label: t('type.publish'),
					disabled: act.pending,
					run: () => publish(record, configCtx)
				}
			];
		}
		if (record?.status === 'published') {
			return [
				{
					key: 'new-version',
					icon: 'lucide:copy-plus',
					label: t('type.new_version'),
					disabled: act.pending,
					run: () => newVersion(record, configCtx)
				}
			];
		}
		return [];
	});
</script>

{#snippet lines(
	entries: readonly { readonly name: string; readonly text: string; readonly mark: string }[]
)}
	<ul class="divide-y text-sm">
		{#each entries as entry, index (index)}
			<li class="py-1.5">
				<Inline gap="sm" align="baseline" justify="between">
					<span class="min-w-0 break-words">
						{entry.name}
						{#if entry.text !== ''}<span class="text-meta block break-words">
								{entry.text}
							</span>{/if}
					</span>
					<span class="text-meta shrink-0">{entry.mark}</span>
				</Inline>
			</li>
		{:else}
			<li class="text-meta">—</li>
		{/each}
	</ul>
{/snippet}

{#snippet sectionsEditor({ value, on_change, disabled }: FieldEditor)}
	<SectionsEditor
		{ctx}
		sections={held(Sections, value)}
		{disabled}
		on_change={(next) => on_change(next.map((one) => ({ ...one })))}
	/>
{/snippet}
{#snippet sectionsView()}
	<Stack gap="md">
		{#each record?.sections ?? [] as section (section.key)}
			<section>
				<h4 class="text-label">
					{section.title}{section.repeats ? ` · ${t('type.repeats')}` : ''}
				</h4>
				{@render lines(
					section.fields.map((field) => ({
						name: field.title,
						text: [field.choices?.join(', '), field.hint].filter(Boolean).join(' · '),
						mark: [t(`type.${field.type}`), field.unit, field.required ? t('type.required') : null]
							.filter(Boolean)
							.join(' · ')
					}))
				)}
			</section>
		{/each}
	</Stack>
{/snippet}
{#snippet rulesEditor({ value, on_change, disabled, form }: FieldEditor)}
	<ChecksEditor
		{ctx}
		checks={{ of: 'rules', held: held(Rules, value) }}
		sections={[...held(Sections, form.values['sections'] ?? null)]}
		{disabled}
		{on_change}
	/>
{/snippet}
{#snippet rulesView()}
	{@render lines(
		(record?.rules ?? []).map((rule) => ({
			name: rule.name,
			text: rule.formula,
			mark: rule.severity === 'warning' ? t('type.warning') : ''
		}))
	)}
{/snippet}
{#snippet lookupsEditor({ value, on_change, disabled, form }: FieldEditor)}
	<ChecksEditor
		{ctx}
		checks={{ of: 'lookups', held: held(Lookups, value) }}
		sections={[...held(Sections, form.values['sections'] ?? null)]}
		{tables}
		more_tables={lookupTables?.current !== undefined && lookupTables.current.next !== null}
		{disabled}
		{on_change}
	/>
{/snippet}
{#snippet lookupsView()}
	{@render lines(
		(record?.lookups ?? []).map((lookup) => ({
			name: lookup.name,
			text: [
				named(lookup.value),
				t(`type.${lookup.compare}`),
				lookup.percent == null ? null : `${lookup.percent}%`,
				lookup.attribute,
				tableName(lookup.table)
			]
				.filter(Boolean)
				.join(' · '),
			mark: lookup.severity === 'warning' ? t('type.warning') : ''
		}))
	)}
{/snippet}
{#snippet questionsEditor({ value, on_change, disabled }: FieldEditor)}
	<ChecksEditor
		{ctx}
		checks={{ of: 'semantic_checks', held: held(Questions, value) }}
		sections={null}
		{disabled}
		{on_change}
	/>
{/snippet}
{#snippet questionsView()}
	{@render lines(
		(record?.semantic_checks ?? []).map((check) => ({
			name: check.name,
			text: check.question,
			mark: check.severity === 'warning' ? t('type.warning') : ''
		}))
	)}
{/snippet}
{#snippet guidanceEditor({ value, on_change, id, disabled }: FieldEditor)}
	<Textarea
		{id}
		{disabled}
		value={typeof value === 'string' ? value : ''}
		oninput={(event) => on_change(event.currentTarget.value || null)}
	/>
{/snippet}
{#snippet namedByEditor({ value, on_change, disabled, id, form }: FieldEditor)}
	<Combobox
		{id}
		multiple
		options={valuePaths([...held(Sections, form.values['sections'] ?? null)])
			.filter(({ path }) => !path.includes('[]'))
			.map(({ path, section, field }) => ({
				value: path,
				label: field.title,
				group: section.title
			}))}
		value={held(Schema.Array(Schema.String), value)}
		{disabled}
		on_change={(next) => on_change([...next])}
	/>
{/snippet}
{#snippet namedByView()}
	<span class="text-sm">{(record?.named_by ?? []).map(named).join(', ') || '—'}</span>
{/snippet}

<RecordShell
	{ctx}
	of="document_types"
	mode={view.mode}
	{...record === null
		? { values: view.mode === 'create' ? view.values : {} }
		: { id: record.id, subtitle: ['status'] }}
	record_actions={recordActions}
>
	<Form
		{ctx}
		of="document_types"
		{...record === null
			? { mode: 'create', values: view.mode === 'create' ? view.values : {} }
			: { mode: 'update', id: record.id, record }}
		size="content"
	>
		{#snippet children()}
			<Section icon="lucide:file-cog" name="type" title={t('type.about')} first>
				<Grid minimum="compact" align="start">
					<Field {ctx} name="name" />
					{#if record === null}<Field {ctx} name="key" />{/if}
					<Field {ctx} name="named_by" editor={namedByEditor} view={namedByView} />
				</Grid>
				<Field {ctx} name="guidance" editor={guidanceEditor} />
			</Section>
			<Section
				icon="lucide:text-cursor-input"
				name="sections"
				title={t('models.document_types.fields.sections')}
				hint={t('type.sections_hint')}
			>
				<Field {ctx} name="sections" editor={sectionsEditor} view={sectionsView} />
			</Section>
			<Section
				icon="lucide:calculator"
				name="rules"
				title={t('models.document_types.fields.rules')}
				hint={t('type.rules_hint')}
			>
				<Field {ctx} name="rules" editor={rulesEditor} view={rulesView} />
			</Section>
			<Section
				icon="lucide:table-properties"
				name="lookups"
				title={t('models.document_types.fields.lookups')}
				hint={t('type.lookups_hint')}
			>
				<Field {ctx} name="lookups" editor={lookupsEditor} view={lookupsView} />
			</Section>
			<Section
				icon="lucide:message-circle-question"
				name="semantic_checks"
				title={t('models.document_types.fields.semantic_checks')}
				hint={t('type.questions_hint')}
			>
				<Field {ctx} name="semantic_checks" editor={questionsEditor} view={questionsView} />
			</Section>
		{/snippet}
	</Form>
</RecordShell>
