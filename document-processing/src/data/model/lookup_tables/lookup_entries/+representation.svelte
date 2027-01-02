<script lang="ts">
	import type { Json } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Field,
		FieldControl,
		Form,
		Icon,
		Input,
		RecordShell,
		Section,
		type FieldEditor,
		type Value
	} from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import * as ReadonlyArray from 'effect/Array';
	import * as Predicate from 'effect/Predicate';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'lookup_entries'>; ctx: ModelPageContext<'lookup_entries'> } =
		$props();
	const t = ctx.t;
	const prefix = $props.id();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const scoped = $derived(view.mode !== 'create' || view.values.table_id !== undefined);

	type Pair = { readonly key: string; readonly value: string };
	const toPairs = (value: Value): readonly Pair[] => {
		if (value === null || !Predicate.isObject(value) || ReadonlyArray.isArray(value)) return [];
		return Object.entries(value).map(([key, held]) => ({
			key,
			value: held == null ? '' : String(held)
		}));
	};
	const toRecord = (pairs: readonly Pair[]): { [name: string]: Json } => {
		const out: { [name: string]: Json } = {};
		for (const pair of pairs) {
			const name = pair.key.trim();
			if (name === '') continue;
			const trimmed = pair.value.trim();
			const number = Number(trimmed);
			out[name] = trimmed !== '' && Number.isFinite(number) ? number : trimmed;
		}
		return out;
	};
</script>

{#snippet attributesEditor({ value, on_change, disabled }: FieldEditor)}
	{@const pairs = toPairs(value)}
	<Stack gap="sm">
		{#each pairs as pair, index (index)}
			<Inline gap="sm" align="end">
				<Bound size="fill">
					<Grid minimum="compact" align="end">
						<FieldControl id={`${prefix}-k-${index}`} label={t('entries.figure_name')}>
							<Input
								id={`${prefix}-k-${index}`}
								value={pair.key}
								autocapitalize="none"
								autocorrect="off"
								spellcheck={false}
								{disabled}
								oninput={(event) => {
									const next = pairs.with(index, { ...pair, key: event.currentTarget.value });
									on_change(toRecord(next));
								}}
							/>
						</FieldControl>
						<FieldControl id={`${prefix}-v-${index}`} label={t('entries.figure_value')}>
							<Input
								id={`${prefix}-v-${index}`}
								value={pair.value}
								{disabled}
								oninput={(event) => {
									const next = pairs.with(index, { ...pair, value: event.currentTarget.value });
									on_change(toRecord(next));
								}}
							/>
						</FieldControl>
					</Grid>
				</Bound>
				{#if !disabled}
					<Button
						variant="ghost"
						size="icon"
						aria-label={t('action.delete')}
						onclick={() => on_change(toRecord(pairs.toSpliced(index, 1)))}
					>
						<Icon name="lucide:trash-2" class="size-4" />
					</Button>
				{/if}
			</Inline>
		{:else}
			<p class="text-meta">{t('entries.no_figures')}</p>
		{/each}
		{#if !disabled}
			<div>
				<Button
					variant="outline"
					onclick={() => {
						const next = [...pairs, { key: `figure_${pairs.length + 1}`, value: '' }];
						on_change(toRecord(next));
					}}
				>
					<Icon name="lucide:plus" class="size-4" />{t('entries.add_figure')}
				</Button>
			</div>
		{/if}
	</Stack>
{/snippet}

{#snippet attributesView()}
	{@const pairs = toPairs(record?.attributes ?? null)}
	{#if pairs.length === 0}
		<span class="text-meta">—</span>
	{:else}
		<ul class="divide-y text-sm">
			{#each pairs as pair (pair.key)}
				<li class="py-1.5">
					<Inline gap="md" align="baseline" justify="between">
						<span class="text-muted-foreground min-w-0 break-words">{pair.key}</span>
						<span class="min-w-0 text-right font-medium break-words tabular-nums">{pair.value}</span
						>
					</Inline>
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="lookup_entries"
	mode={view.mode}
	{...record === null
		? { values: view.mode === 'create' ? view.values : {} }
		: { id: record.id, subtitle: ['table_id'] }}
>
	<Form
		{ctx}
		of="lookup_entries"
		{...record === null
			? { mode: 'create', values: view.mode === 'create' ? view.values : {} }
			: { mode: 'update', id: record.id, record }}
		size="content"
	>
		{#snippet children()}
			<Grid minimum="compact" align="start">
				{#if !scoped}<Field {ctx} name="table_id" />{/if}
				<Field {ctx} name="code" />
				<Field {ctx} name="label" />
			</Grid>
			<Section
				icon="lucide:sliders-horizontal"
				name="attributes"
				title={t('models.lookup_entries.fields.attributes')}
			>
				<Field {ctx} name="attributes" editor={attributesEditor} view={attributesView} />
			</Section>
		{/snippet}
	</Form>
</RecordShell>
