<script lang="ts">
	/**
	 * The agreed allowances: one row per catalog item of the stint's law, its amount, and a remove. The catalog row
	 * owns the allowance; the terms state only how much.
	 */
	import {
		Button,
		Combobox,
		Icon,
		Input,
		type FieldEditor,
		type Value,
		value_object
	} from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Law } from '../../../data/model/jurisdiction/service/law.js';
	import { isJsonObject } from '../../foundation.js';

	let {
		ctx,
		field,
		law
	}: {
		ctx: PageContext;
		field: Pick<FieldEditor, 'id' | 'value' | 'disabled' | 'on_change'>;
		law: Law | undefined;
	} = $props();
	// a catalogue row whose conversion reads the agreed amount is stated in the terms; a formula row computes itself
	const choices = $derived(
		(law?.rows.allowance_catalog ?? [])
			.filter((row) => /allowances\.[A-Z0-9_]+/.test(String(row.conversion ?? '')))
			.map((row) => ({
				value:
					isJsonObject(row.lookup) && typeof row.lookup.allowance === 'string'
						? row.lookup.allowance
						: String(row.code),
				label: String(row.code),
				description: String(row.code)
			}))
	);
	const entries = $derived(value_object(field.value) ? Object.entries(field.value) : []);
	const amountOf = (value: Value): number =>
		value_object(value) && typeof value.amount === 'number' ? value.amount : 0;
	const record = (rows: readonly (readonly [string, Value])[]) => Object.fromEntries(rows);
	const set = (code: string, next: Value) =>
		field.on_change(record(entries.map(([key, value]) => [key, key === code ? next : value])));
	const rename = (from: string, to: string) => {
		if (to === from || entries.some(([key]) => key === to)) return;
		field.on_change(record(entries.map(([key, value]) => [key === from ? to : key, value])));
	};
	const remove = (code: string) => field.on_change(record(entries.filter(([key]) => key !== code)));
	const add = (code: string | null) => {
		if (code === null) return;
		field.on_change(record([...entries, [code, { amount: 0 }]]));
	};
	const unused = $derived(
		choices.filter((choice) => !entries.some(([key]) => key === choice.value))
	);
</script>

<Stack gap="sm">
	{#each entries as [code, value], index (code)}
		<Inline gap="sm" class="items-center">
			<Combobox
				id={`${field.id}-${index}`}
				disabled={field.disabled}
				value={code}
				options={choices}
				display={code}
				on_change={(next) => next !== null && rename(code, next)}
			/>
			<Input
				type="number"
				min="0"
				disabled={field.disabled}
				value={amountOf(value)}
				aria-label={code}
				oninput={(event) => set(code, { amount: Number(event.currentTarget.value) })}
			/>
			<Button
				variant="ghost"
				size="icon"
				disabled={field.disabled}
				aria-label={ctx.t('component.remove_item', { item: code })}
				onclick={() => remove(code)}
			>
				<Icon name="lucide:x" class="size-3.5" />
			</Button>
		</Inline>
	{/each}
	{#if !field.disabled}
		<Combobox
			id={`${field.id}-add`}
			value={null}
			options={unused}
			placeholder={ctx.t('component.add_allowance')}
			searchable
			on_change={add}
		/>
	{/if}
</Stack>
