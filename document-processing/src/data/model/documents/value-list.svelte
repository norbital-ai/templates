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
	import { Bound, Cluster, Column, Columns, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		withKeys,
		type DocumentType,
		type Field
	} from '../../../service/document_type/+service.js';
	import type { Place } from '../../../service/reading/+service.js';
	import {
		corrected,
		isValueCorrected,
		rowsOf,
		valuesOf,
		type Correction,
		type Value
	} from '../../../service/values/+service.js';
	import { shown } from '../../../lib/shown.js';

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
		on_change_rows,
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
		on_correct: ((value: Value, next: FieldValue) => void) | null;
		on_restore: ((value: Value) => void) | null;
		on_change_rows:
			((sectionKey: string, nextRows: readonly Json[] | null, removedLine?: number) => void) | null;
		on_mark: ((value: Value) => void) | null;
	} = $props();
	const t = ctx.t;
	const prefix = $props.id();

	const effective = $derived(corrected(extracted, corrections));
	const keyedSections = $derived(withKeys(sections));
	const values = $derived(valuesOf(sections, effective));
	const asRead = $derived(new Map(valuesOf(sections, extracted).map((one) => [one.path, one])));
	const valuesBySection = $derived(Map.groupBy(values, (one) => one.sectionKey));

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

	const addLine = (section: (typeof keyedSections)[number]) => {
		if (on_change_rows === null) return;
		const blank = Object.fromEntries(section.fields.map((field) => [field.key, null]));
		on_change_rows(section.key, [...rowsOf(effective, section.key), blank]);
	};

	const removeLine = (sectionKey: string, line: number) => {
		if (on_change_rows === null) return;
		on_change_rows(sectionKey, rowsOf(effective, sectionKey).toSpliced(line, 1), line);
	};
</script>

{#snippet row(value: Value)}
	{@const changed = isValueCorrected(value, extracted, corrections)}
	{@const place = places.find((one) => one.path === value.path)}
	{@const before = asRead.get(value.path)}
	{@const chosen = selected === value.path}
	{@const wasText = t('values.was', {
		value: before === undefined ? '—' : shown(before, ctx)
	})}
	<div
		class={['rounded-sm px-2 py-1.5', chosen ? 'bg-accent/60' : 'hover:bg-accent/30']}
		data-value={value.path}
	>
		<button
			type="button"
			class="block w-full text-left text-sm"
			aria-pressed={chosen}
			onclick={() => on_select(value.path)}
		>
			<Columns count={5} gap="sm" collapse="none">
				<Column span={2}>
					<span class="text-muted-foreground block min-w-0 break-words">
						{value.field.title}
					</span>
				</Column>
				<Column span={3}>
					<Stack gap="xs">
						<span class="min-w-0 font-medium break-words tabular-nums">
							{#if failed.has(value.path)}
								<Icon name="lucide:circle-x" class="text-destructive inline size-3.5 shrink-0" />
							{/if}
							{shown(value, ctx)}
						</span>
						{#if changed}
							<Badge variant="outline" class="max-w-full" title={wasText}>
								<span class="truncate">{wasText}</span>
							</Badge>
						{/if}
					</Stack>
				</Column>
			</Columns>
		</button>
		{#if chosen && editing === value.path}
			<Bound pad="xs">
				<Stack gap="sm">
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
			</Bound>
		{:else if chosen && (place === undefined || on_correct !== null || on_mark !== null)}
			<Bound pad="xs">
				<Cluster gap="sm" align="center">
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
					{#if changed && on_restore !== null}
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
			</Bound>
		{/if}
	</div>
{/snippet}

<Bound pad="xs" bind:ref={list}>
	<Stack gap="md">
		{#each keyedSections as section (section.key)}
			{@const held = valuesBySection.get(section.key) ?? []}
			{@const hasListEdit = corrections.some((one) => one.path === section.key)}
			<section>
				<Inline gap="sm" align="center" justify="between" class="px-2 pb-1">
					<h3 class="text-label min-w-0 break-words">{section.title}</h3>
					{#if section.repeats && on_change_rows !== null}
						<Cluster gap="xs" align="center">
							{#if hasListEdit}
								<Button
									variant="ghost"
									disabled={pending}
									onclick={() => on_change_rows(section.key, null)}
								>
									{t('values.restore_lines')}
								</Button>
							{/if}
							<Button variant="outline" disabled={pending} onclick={() => addLine(section)}>
								<Icon name="lucide:plus" class="size-3.5" />{t('values.add_line')}
							</Button>
						</Cluster>
					{/if}
				</Inline>
				{#if section.repeats}
					{#each Map.groupBy(held, (one) => one.line) as [line, ones] (line)}
						{#if line !== null}
							<Inline gap="sm" align="center" justify="between" class="px-2 pt-2">
								<p class="text-meta tabular-nums">{t('values.line', { line: line + 1 })}</p>
								{#if on_change_rows !== null}
									<Button
										variant="ghost"
										size="icon"
										disabled={pending}
										aria-label={t('values.remove_line', { line: line + 1 })}
										onclick={() => removeLine(section.key, line)}
									>
										<Icon name="lucide:trash-2" class="size-3.5" />
									</Button>
								{/if}
							</Inline>
						{/if}
						{#each ones as value (value.path)}{@render row(value)}{/each}
					{:else}
						<p class="text-meta px-2">{t('values.no_lines')}</p>
					{/each}
				{:else}
					{#each held as value (value.path)}{@render row(value)}{/each}
				{/if}
			</section>
		{:else}
			<p class="text-meta">{t('values.none')}</p>
		{/each}
	</Stack>
</Bound>
