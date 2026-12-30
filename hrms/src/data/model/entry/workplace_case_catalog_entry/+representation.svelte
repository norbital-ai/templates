<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		create_values,
		Field,
		Form,
		RecordShell,
		StructuredData,
		is_json_schema,
		use_record_controller,
		type FieldEditor,
		type FieldView,
		type InsertOf,
		type JsonSchema
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { isJsonObject } from '../../../../service/foundation/+service.js';
	import { pageLaws } from '../../../../lib/ui/law.svelte.js';
	import CatalogField from '../../../../lib/ui/settings/catalog_field.svelte';
	import { entryCompany } from '../../../../lib/ui/person/entry_company.svelte.js';
	import ScopedPersonField from '../../../../lib/ui/person/scoped_person_field.svelte';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'workplace_case_catalog_entry'>;
		ctx: ModelPageContext<'workplace_case_catalog_entry'>;
	} = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const clock = ctx.clock('day');
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);

	const given = create_values<InsertOf<'workplace_case_catalog_entry'>>();
	const company = entryCompany(ctx, () => liveForm?.get('employment_id') ?? record?.employment_id);
	const laws = pageLaws(ctx, () => (company.law === undefined ? [] : [company.law]));
	const openedDay = $derived.by(() => {
		const on = liveForm?.get('opened_on') ?? record?.opened_on;
		return typeof on === 'string' && on !== '' ? on : String(clock.today);
	});
	const selectedCode = $derived.by(() => {
		const raw = liveForm?.get('catalog_code') ?? record?.catalog_code;
		return typeof raw === 'string' && raw !== '' ? raw : null;
	});
	const inputSchema = $derived.by<JsonSchema | undefined>(() => {
		if (selectedCode === null) return undefined;
		const row = laws
			.on(company.law, openedDay)
			?.rows.workplace_case_catalog.find((held) => held.code === selectedCode);
		const candidate = isJsonObject(row?.lookup) ? row.lookup.input_schema : undefined;
		return is_json_schema(candidate) ? candidate : undefined;
	});
</script>

{#snippet inputsEditor(field: FieldEditor)}
	<StructuredData
		{ctx}
		{...inputSchema === undefined ? {} : { schema: inputSchema }}
		value={field.value}
		mode="edit"
		name={field.name}
		id={field.id}
		disabled={field.disabled}
		on_change={field.on_change}
	/>
{/snippet}

{#snippet inputsView(field: FieldView)}
	<StructuredData
		{ctx}
		{...inputSchema === undefined ? {} : { schema: inputSchema }}
		value={field.value}
		mode="view"
		name={field.name}
		id={field.id}
		readonly
	/>
{/snippet}

<RecordShell
	{ctx}
	of="workplace_case_catalog_entry"
	mode={view.mode}
	{...record === null ? { values: given } : { id: record.id }}
>
	<Form
		{ctx}
		of="workplace_case_catalog_entry"
		mode={view.mode}
		size="content"
		{...record === null ? { values: given } : { id: record.id, record }}
	>
		{#snippet children(form)}
			{@const inputsVal = form.get('inputs')}
			{@const hasInputs = isJsonObject(inputsVal) && Object.keys(inputsVal).length > 0}
			<Stack gap="md">
				<Grid minimum="compact">
					<CatalogField {ctx} of="workplace_case_catalog" dated="opened_on" law={company.law} />
					<ScopedPersonField {ctx} entityId={company.id} />
					{#each ['severity', 'opened_on', 'occurred_on', 'scheduled_on', 'closed_on', 'location', 'reference'] as name (name)}<Field
							{ctx}
							{name}
						/>{/each}
				</Grid>
				<Field {ctx} name="description" />
				{#if inputSchema !== undefined || hasInputs}
					<Field
						{ctx}
						name="inputs"
						{...inputSchema === undefined ? {} : { editor: inputsEditor, view: inputsView }}
					/>
				{/if}
				<Field {ctx} name="evidence_file" />
			</Stack>
		{/snippet}
	</Form>
</RecordShell>
