<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Checkbox, Combobox, FieldControl, Icon, Input } from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		FIELD_TYPES,
		type Field,
		type Section
	} from '../../../service/document_type/+service.js';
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
	let choiceDrafts = $state<Record<string, string>>({});
	const choiceValue = (key: string, choices: readonly string[] | null | undefined): string => {
		const held = choiceDrafts[key];
		const joined = (choices ?? []).join(', ');
		if (held !== undefined && listed(held).join('\0') === (choices ?? []).join('\0')) return held;
		return joined;
	};
</script>

{#snippet field(
	one: Field,
	change: (next: Field) => void,
	sectionIndex: number,
	fieldIndex: number
)}
	{@const base = `${prefix}-s${sectionIndex}-f${fieldIndex}`}
	<Grid minimum="compact" align="end">
		<FieldControl id={`${base}-title`} label={t('type.value')}>
			<Input
				id={`${base}-title`}
				value={one.title}
				aria-label={t('type.value')}
				{disabled}
				oninput={(event) => change({ ...one, title: event.currentTarget.value })}
			/>
		</FieldControl>
		<FieldControl id={`${base}-type`} label={t('type.kind')}>
			<Combobox
				id={`${base}-type`}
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
			{@const choiceKey = `${sectionIndex}:${fieldIndex}`}
			<FieldControl id={`${base}-choices`} label={t('type.choices')}>
				<Input
					id={`${base}-choices`}
					value={choiceValue(choiceKey, one.choices)}
					aria-label={t('type.choices')}
					{disabled}
					oninput={(event) => {
						const raw = event.currentTarget.value;
						choiceDrafts[choiceKey] = raw;
						change({ ...one, choices: listed(raw) });
					}}
					onblur={() => {
						delete choiceDrafts[choiceKey];
					}}
				/>
			</FieldControl>
		{:else if one.type === 'number'}
			<FieldControl id={`${base}-unit`} label={t('type.unit')}>
				<Input
					id={`${base}-unit`}
					value={one.unit ?? ''}
					aria-label={t('type.unit')}
					{disabled}
					oninput={(event) => change({ ...one, unit: event.currentTarget.value || null })}
				/>
			</FieldControl>
		{/if}
		<FieldControl id={`${base}-hint`} label={t('type.hint')}>
			<Input
				id={`${base}-hint`}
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

{#snippet section(
	one: Section,
	change: (next: Section) => void,
	sectionIndex: number,
	removeSection: () => void
)}
	{@const base = `${prefix}-s${sectionIndex}`}
	<Stack gap="sm">
		<Inline gap="sm" align="end">
			<Bound size="fill">
				<Grid minimum="compact" align="end">
					<FieldControl id={`${base}-title`} label={t('type.section')}>
						<Input
							id={`${base}-title`}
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
			</Bound>
			{#if !disabled}
				<Button
					variant="ghost"
					size="icon"
					class="shrink-0"
					aria-label={t('action.delete')}
					onclick={removeSection}
				>
					<Icon name="lucide:trash-2" class="size-4" />
				</Button>
			{/if}
		</Inline>
		<div class="border-l pl-3">
			<EntryList
				entries={one.fields}
				blank={{ title: '', type: 'text' }}
				add={t('type.add_value')}
				remove={t('action.delete')}
				empty={t('type.no_values')}
				{disabled}
				on_change={(fields) => change({ ...one, fields })}
			>
				{#snippet entry(item, update, fieldIndex)}
					{@render field(item, update, sectionIndex, fieldIndex)}
				{/snippet}
			</EntryList>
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
	inline_remove={false}
	entry={section}
	{on_change}
/>
