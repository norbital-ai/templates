<!--
@component
The checks made on a document's values: rules, lookups, and questions the reader answers.
-->
<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, FieldControl, Input, type Value } from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { valuePaths, type DocumentType, type Lookup } from '../../../lib/document-type.js';
	import EntryList from './entry-list.svelte';

	type Rule = NonNullable<DocumentType['rules']>[number];
	type Question = NonNullable<DocumentType['semantic_checks']>[number];
	type Checks =
		| { readonly of: 'rules'; readonly held: readonly Rule[] }
		| { readonly of: 'lookups'; readonly held: readonly Lookup[] }
		| { readonly of: 'semantic_checks'; readonly held: readonly Question[] };

	let {
		ctx,
		checks,
		sections,
		disabled,
		on_change
	}: {
		ctx: PageContext;
		checks: Checks;
		sections: DocumentType['sections'];
		disabled: boolean;
		on_change(next: Value): void;
	} = $props();
	const t = ctx.t;
	const prefix = $props.id();

	const tables = ctx.query({
		lookup_tables: { fields: ['key', 'name'], order_by: { name: 'asc' }, limit: 500 }
	});
	const paths = $derived(valuePaths(sections));
	const values = $derived(
		paths.map(({ path, section, field }) => ({
			value: path,
			label: field.title,
			group: section.title
		}))
	);
	const named = $derived(
		(tables.current?.lookup_tables.rows ?? []).map((table) => ({
			value: table.key,
			label: table.name
		}))
	);
	const severities = $derived(
		(['error', 'warning'] as const).map((value) => ({ value, label: t(`type.${value}`) }))
	);
	const compares = $derived(
		(['listed', 'equal_to', 'at_most', 'at_least', 'within_percent'] as const).map((value) => ({
			value,
			label: t(`type.${value}`)
		}))
	);
</script>

{#snippet text(label: string, value: string, change: (next: string) => void)}
	<FieldControl id={`${prefix}-${label}`} {label}>
		<Input
			{value}
			aria-label={label}
			{disabled}
			oninput={(event) => change(event.currentTarget.value)}
		/>
	</FieldControl>
{/snippet}

{#snippet severity(value: 'error' | 'warning', change: (next: 'error' | 'warning') => void)}
	<FieldControl id={`${prefix}-severity`} label={t('type.severity')}>
		<Combobox
			options={severities}
			{value}
			aria-label={t('type.severity')}
			{disabled}
			on_change={(next) => {
				if (next !== null) change(next);
			}}
		/>
	</FieldControl>
{/snippet}

{#snippet rule(one: Rule, change: (next: Rule) => void)}
	<Grid minimum="compact" align="end">
		{@render text(t('type.rule'), one.name, (name) => change({ ...one, name }))}
		{@render text(t('type.formula'), one.formula, (formula) => change({ ...one, formula }))}
		{@render severity(one.severity, (next) => change({ ...one, severity: next }))}
	</Grid>
{/snippet}

{#snippet lookup(one: Lookup, change: (next: Lookup) => void)}
	<Grid minimum="compact" align="end">
		{@render text(t('type.rule'), one.name, (name) => change({ ...one, name }))}
		<FieldControl id={`${prefix}-value`} label={t('type.value')}>
			<Combobox
				options={values}
				value={one.value}
				aria-label={t('type.value')}
				{disabled}
				on_change={(next) => change({ ...one, value: next ?? '' })}
			/>
		</FieldControl>
		<FieldControl id={`${prefix}-compare`} label={t('type.compare')}>
			<Combobox
				options={compares}
				value={one.compare}
				aria-label={t('type.compare')}
				{disabled}
				on_change={(next) => {
					if (next !== null) change({ ...one, compare: next });
				}}
			/>
		</FieldControl>
		<FieldControl id={`${prefix}-table`} label={t('models.lookup_tables.singular')}>
			<Combobox
				options={named}
				value={one.table}
				aria-label={t('models.lookup_tables.singular')}
				{disabled}
				on_change={(next) => change({ ...one, table: next ?? '' })}
			/>
		</FieldControl>
		<FieldControl id={`${prefix}-code`} label={t('type.code')} help={t('type.code_help')}>
			<Combobox
				options={values}
				value={one.code}
				aria-label={t('type.code')}
				{disabled}
				on_change={(next) => change({ ...one, code: next ?? '' })}
			/>
		</FieldControl>
		{#if one.compare !== 'listed'}
			{@render text(t('type.attribute'), one.attribute ?? '', (attribute) =>
				change({ ...one, attribute: attribute || null })
			)}
		{/if}
		{#if one.compare === 'within_percent'}
			<FieldControl id={`${prefix}-percent`} label={t('type.percent')}>
				<Input
					type="number"
					min="0"
					value={one.percent ?? ''}
					aria-label={t('type.percent')}
					{disabled}
					onchange={(event) => {
						const percent = event.currentTarget.valueAsNumber;
						change({ ...one, percent: Number.isFinite(percent) ? percent : null });
					}}
				/>
			</FieldControl>
		{/if}
		{@render severity(one.severity, (next) => change({ ...one, severity: next }))}
	</Grid>
{/snippet}

{#snippet question(one: Question, change: (next: Question) => void)}
	<Grid minimum="compact" align="end">
		{@render text(t('type.rule'), one.name, (name) => change({ ...one, name }))}
		{@render text(t('type.question'), one.question, (next) => change({ ...one, question: next }))}
		{@render severity(one.severity, (next) => change({ ...one, severity: next }))}
	</Grid>
{/snippet}

{#if checks.of === 'rules'}
	<Stack gap="sm">
		<EntryList
			entries={checks.held}
			blank={{ name: '', formula: '', severity: 'error' }}
			add={t('type.add_rule')}
			remove={t('action.delete')}
			empty={t('type.no_rules')}
			{disabled}
			entry={rule}
			on_change={(next) => on_change([...next])}
		/>
		{#if !disabled && paths.length > 0}
			<p class="text-meta">
				{t('type.formula_names')}
				<code>{paths.map(({ path }) => path.replace('[]', '')).join(', ')}</code>
			</p>
		{/if}
	</Stack>
{:else if checks.of === 'lookups'}
	<EntryList
		entries={checks.held}
		blank={{ name: '', value: '', table: '', code: '', compare: 'listed', severity: 'error' }}
		add={t('type.add_lookup')}
		remove={t('action.delete')}
		empty={t('type.no_lookups')}
		{disabled}
		entry={lookup}
		on_change={(next) => on_change([...next])}
	/>
{:else}
	<EntryList
		entries={checks.held}
		blank={{ name: '', question: '', severity: 'error' }}
		add={t('type.add_question')}
		remove={t('action.delete')}
		empty={t('type.no_questions')}
		{disabled}
		entry={question}
		on_change={(next) => on_change([...next])}
	/>
{/if}
