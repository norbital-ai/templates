<script lang="ts">
	/**
	 * A stint's dated events, one row each: its kind, its day, the day leave starts where that is earlier, and its last
	 * day. The kind is one of those the stint's law names (`lookup.event_kinds`): a kind typed by hand that no row of the
	 * law reads opens nothing. A law that names none takes any text.
	 */
	import {
		Button,
		Combobox,
		Editor,
		FieldControl,
		Icon,
		Input,
		enum_text,
		label,
		type Value,
		value_object
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Law } from '../../../service/law_fold/+service.js';
	import { isJsonObject } from '../../../service/foundation/+service.js';

	let {
		ctx,
		id,
		value,
		disabled,
		law,
		on_change
	}: {
		ctx: PageContext;
		id: string;
		value: Value;
		disabled: boolean;
		law: Law | undefined;
		on_change: (next: Value) => void;
	} = $props();
	const DATE = { kind: 'date', optional: true } as const;
	const DAYS = { kind: 'int', optional: true } as const;
	const events = $derived(Array.isArray(value) ? value.filter(value_object) : []);
	const named = $derived.by(() => {
		const lookup = law?.settings.lookup;
		const kinds = isJsonObject(lookup) ? lookup.event_kinds : undefined;
		return Array.isArray(kinds) ? kinds.filter((kind) => typeof kind === 'string') : undefined;
	});
	/** The law's kinds, beside any the stint already holds. */
	const options = $derived(
		[
			...new Set([
				...(named ?? []),
				...events.flatMap((event) => (typeof event.kind === 'string' ? [event.kind] : []))
			])
		].map((kind) => ({ value: kind, label: enum_text(kind) }))
	);
	// only a law whose rows read an event's own days asks for them
	const allocates = $derived(
		JSON.stringify(law?.rows.leave_catalog ?? []).includes('allocated_days')
	);
	const put = (index: number, name: string, next: Value) =>
		on_change(events.map((event, at) => (at === index ? { ...event, [name]: next } : event)));
	const text = (value: Value | undefined) => (typeof value === 'string' ? value : null);
</script>

<Stack gap="sm">
	{#each events as event, index (index)}
		<Grid tracks={disabled ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) auto'} gap="sm" align="end">
			<Grid minimum="compact">
				<FieldControl id={`${id}-${index}-kind`} label={label(ctx, 'employment', 'events.kind')}>
					{#if named === undefined}
						<Input
							id={`${id}-${index}-kind`}
							{disabled}
							value={text(event.kind) ?? ''}
							oninput={(input) => put(index, 'kind', input.currentTarget.value)}
						/>
					{:else}
						<Combobox
							id={`${id}-${index}-kind`}
							{disabled}
							value={text(event.kind)}
							{options}
							display={text(event.kind) === null ? '' : enum_text(text(event.kind) ?? '')}
							searchable
							on_change={(next) => next !== null && put(index, 'kind', next)}
						/>
					{/if}
				</FieldControl>
				{#each ['on', 'opened_on', 'ended_on'] as name (name)}
					<FieldControl
						id={`${id}-${index}-${name}`}
						label={label(ctx, 'employment', `events.${name}`)}
						readonly={disabled}
					>
						<Editor
							{ctx}
							id={`${id}-${index}-${name}`}
							{name}
							kind={DATE}
							{disabled}
							value={event[name] ?? null}
							on_change={(next) => put(index, name, next ?? null)}
						/>
					</FieldControl>
				{/each}
				{#if allocates}
					<FieldControl
						id={`${id}-${index}-allocated_days`}
						label={label(ctx, 'employment', 'events.allocated_days')}
						readonly={disabled}
					>
						<Editor
							{ctx}
							id={`${id}-${index}-allocated_days`}
							name="allocated_days"
							kind={DAYS}
							{disabled}
							value={event.allocated_days ?? null}
							on_change={(next) => put(index, 'allocated_days', next ?? null)}
						/>
					</FieldControl>
				{/if}
			</Grid>
			{#if !disabled}
				<Button
					variant="ghost"
					size="icon"
					aria-label={ctx.t('component.remove_event')}
					onclick={() => on_change(events.filter((_, at) => at !== index))}
				>
					<Icon name="lucide:x" class="size-3.5" />
				</Button>
			{/if}
		</Grid>
	{/each}
	{#if !disabled}
		<Inline>
			<Button variant="outline" onclick={() => on_change([...events, { kind: null, on: null }])}>
				{ctx.t('component.add_event')}
			</Button>
		</Inline>
	{:else if events.length === 0}
		<span>—</span>
	{/if}
</Stack>
