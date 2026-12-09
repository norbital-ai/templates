<!--
@component
The values read from a document, in the groups its type asks for them in. Choosing one shows where it is in the files,
and offers to correct it or to mark its place.
-->
<script lang="ts">
	import type { Json } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Editor,
		Icon,
		type Kind,
		type Value as FieldValue
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import type { DocumentType, Field } from '../../../lib/document-type.js';
	import type { Place } from '../../../lib/reading.js';
	import { corrected, valuesOf, type Correction, type Value } from '../../../lib/values.js';
	import { shown } from './shown.js';

	let {
		ctx,
		sections,
		extracted,
		corrections,
		places,
		failed,
		selected,
		marking,
		pending,
		on_select,
		on_correct,
		on_restore,
		on_mark
	}: {
		ctx: PageContext;
		sections: DocumentType['sections'];
		extracted: Json;
		corrections: readonly Correction[];
		places: readonly Place[];
		failed: ReadonlySet<string>;
		selected: string | null;
		marking: string | null;
		pending: boolean;
		on_select(path: string): void;
		/** `null` for someone who may not. */
		on_correct: ((value: Value, next: FieldValue) => void) | null;
		on_restore: ((value: Value) => void) | null;
		on_mark: ((value: Value) => void) | null;
	} = $props();
	const t = ctx.t;
	const prefix = $props.id();

	const values = $derived(valuesOf(sections, corrected(extracted, corrections)));
	const asRead = $derived(new Map(valuesOf(sections, extracted).map((one) => [one.path, one])));
	const groups = $derived([...Map.groupBy(values, (one) => one.section)]);

	let editing = $state<string | null>(null);
	let draft = $state<FieldValue>(null);
	let list = $state<HTMLElement | null>(null);
	watch(
		() => selected,
		(path) => {
			if (path !== editing) editing = null;
			if (path !== null)
				list
					?.querySelector(`[data-value="${CSS.escape(path)}"]`)
					?.scrollIntoView({ block: 'nearest' });
		}
	);
	// the corrected value is in
	watch([() => corrections], () => {
		editing = null;
	});

	watch(
		() => editing,
		(path) => {
			if (path !== null)
				list
					?.querySelector(`[data-value="${CSS.escape(path)}"]`)
					?.scrollIntoView({ block: 'nearest' });
		}
	);

	const kindOf = (field: Field): Kind => {
		switch (field.type) {
			case 'number':
				return { kind: 'number', optional: true };
			case 'date':
				return { kind: 'date', optional: true };
			case 'choice':
				return { kind: 'enum', values: field.choices ?? [], optional: true };
			case 'yes_no':
				return { kind: 'bool', optional: true };
			default:
				return { kind: 'text', optional: true };
		}
	};
</script>

{#snippet row(value: Value)}
	{@const correction = corrections.find((one) => one.path === value.path)}
	{@const place = places.find((one) => one.path === value.path)}
	{@const before = asRead.get(value.path)}
	{@const chosen = selected === value.path}
	<div
		class={['rounded-sm px-2 py-1.5', chosen ? 'bg-accent/60' : 'hover:bg-accent/30']}
		data-value={value.path}
	>
		<button
			type="button"
			class="grid w-full items-center [--hit-target:2rem] grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 text-left text-sm"
			aria-pressed={chosen}
			onclick={() => on_select(value.path)}
		>
			<span class="text-muted-foreground">
				{value.field.title}
			</span>
			<span class="min-w-0 font-medium break-words tabular-nums">
				{#if failed.has(value.path)}
					<Icon name="lucide:circle-x" class="text-destructive inline size-3.5" />
				{/if}
				{shown(value, ctx)}
				{#if correction !== undefined}
					<Badge variant="outline">
						{t('values.was', {
							value: before === undefined ? '—' : shown(before, ctx)
						})}
					</Badge>
				{/if}
			</span>
		</button>
		{#if chosen && editing === value.path}
			<Stack gap="sm" class="pt-2">
				<Editor
					{ctx}
					id={`${prefix}-edit`}
					name={value.path}
					kind={kindOf(value.field)}
					value={draft}
					on_change={(next) => (draft = next)}
				/>
				<Inline gap="sm">
					<Button disabled={pending} onclick={() => on_correct?.(value, draft)}>
						{t('action.save')}
					</Button>
					<Button variant="ghost" onclick={() => (editing = null)}>{t('action.cancel')}</Button>
				</Inline>
			</Stack>
		{:else if chosen && (place === undefined || on_correct !== null || on_mark !== null)}
			<Cluster gap="sm" align="center" class="pt-2">
				{#if place === undefined}<span class="text-meta">{t('values.no_place')}</span>{/if}
				{#if on_correct !== null}
					<Button
						variant="outline"
						onclick={() => {
							editing = value.path;
							draft = value.value;
						}}
					>
						<Icon name="lucide:pencil" class="size-3.5" />{t('values.correct')}
					</Button>
				{/if}
				{#if correction !== undefined && on_restore !== null}
					<Button variant="ghost" disabled={pending} onclick={() => on_restore(value)}>
						{t('values.restore')}
					</Button>
				{/if}
				{#if on_mark !== null}
					<Button
						variant={marking === value.path ? 'default' : 'ghost'}
						onclick={() => on_mark(value)}
					>
						<Icon name="lucide:scan" class="size-3.5" />
						{marking === value.path ? t('values.marking') : t('values.mark')}
					</Button>
				{/if}
			</Cluster>
		{/if}
	</div>
{/snippet}

<div bind:this={list} class="pb-4">
	<Stack gap="md">
		{#each groups as [title, held] (title)}
			<section>
				<h3 class="text-label px-2 pb-1">{title}</h3>
				{#each Map.groupBy(held, (one) => one.line) as [line, ones] (line)}
					{#if line !== null}<p class="text-meta px-2 pt-2">
							{t('values.line', { line: line + 1 })}
						</p>{/if}
					{#each ones as value (value.path)}{@render row(value)}{/each}
				{/each}
			</section>
		{:else}
			<p class="text-meta">{t('values.none')}</p>
		{/each}
	</Stack>
</div>
