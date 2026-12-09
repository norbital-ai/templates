<!--
@component
What is read from a document: groups of values, a group that repeats being the lines of a table.
-->
<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Checkbox, Combobox, FieldControl, Input } from '@norbital-ai/ui';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { FIELD_TYPES, type Field, type Section } from '../../../lib/document-type.js';
	import EntryList from './entry-list.svelte';

	let {
		ctx,
		sections,
		disabled,
		on_change
	}: {
		ctx: PageContext;
		sections: readonly Section[];
		disabled: boolean;
		on_change(next: readonly Section[]): void;
	} = $props();
	const t = ctx.t;
	const prefix = $props.id();
	const types = $derived(FIELD_TYPES.map((type) => ({ value: type, label: t(`type.${type}`) })));
	const listed = (text: string) =>
		text
			.split(',')
			.map((choice) => choice.trim())
			.filter(Boolean);
</script>

{#snippet field(one: Field, change: (next: Field) => void)}
	<Grid minimum="compact" align="end">
		<FieldControl id={`${prefix}-title`} label={t('type.value')}>
			<Input
				value={one.title}
				aria-label={t('type.value')}
				{disabled}
				oninput={(event) => change({ ...one, title: event.currentTarget.value })}
			/>
		</FieldControl>
		<FieldControl id={`${prefix}-type`} label={t('type.kind')}>
			<Combobox
				options={types}
				value={one.type}
				aria-label={t('type.kind')}
				{disabled}
				on_change={(next) => {
					if (next !== null) change({ ...one, type: next });
				}}
			/>
		</FieldControl>
		{#if one.type === 'choice'}
			<FieldControl id={`${prefix}-choices`} label={t('type.choices')}>
				<Input
					value={(one.choices ?? []).join(', ')}
					aria-label={t('type.choices')}
					{disabled}
					onchange={(event) => change({ ...one, choices: listed(event.currentTarget.value) })}
				/>
			</FieldControl>
		{:else if one.type === 'number'}
			<FieldControl id={`${prefix}-unit`} label={t('type.unit')}>
				<Input
					value={one.unit ?? ''}
					aria-label={t('type.unit')}
					{disabled}
					oninput={(event) => change({ ...one, unit: event.currentTarget.value || null })}
				/>
			</FieldControl>
		{/if}
		<FieldControl id={`${prefix}-hint`} label={t('type.hint')}>
			<Input
				value={one.hint ?? ''}
				aria-label={t('type.hint')}
				{disabled}
				oninput={(event) => change({ ...one, hint: event.currentTarget.value || null })}
			/>
		</FieldControl>
		<Inline as="label" gap="sm" align="center" class="text-sm">
			<Checkbox
				checked={one.required === true}
				{disabled}
				on_checked_change={(checked) => change({ ...one, required: checked })}
			/>
			{t('type.required')}
		</Inline>
	</Grid>
{/snippet}

{#snippet section(one: Section, change: (next: Section) => void)}
	<Stack gap="sm">
		<Grid minimum="compact" align="end">
			<FieldControl id={`${prefix}-section`} label={t('type.section')}>
				<Input
					value={one.title}
					aria-label={t('type.section')}
					{disabled}
					oninput={(event) => change({ ...one, title: event.currentTarget.value })}
				/>
			</FieldControl>
			<Inline as="label" gap="sm" align="center" class="text-sm">
				<Checkbox
					checked={one.repeats === true}
					{disabled}
					on_checked_change={(checked) => change({ ...one, repeats: checked })}
				/>
				{t('type.repeats')}
			</Inline>
		</Grid>
		<div class="border-l pl-4">
			<EntryList
				entries={one.fields}
				blank={{ title: '', type: 'text' }}
				add={t('type.add_value')}
				remove={t('action.delete')}
				empty={t('type.no_values')}
				{disabled}
				entry={field}
				on_change={(fields) => change({ ...one, fields })}
			/>
		</div>
	</Stack>
{/snippet}

<EntryList
	entries={sections}
	blank={{ title: '', fields: [{ title: '', type: 'text' }] }}
	add={t('type.add_section')}
	remove={t('action.delete')}
	empty={t('type.no_values')}
	{disabled}
	entry={section}
	{on_change}
/>
