<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Editor, FieldControl, Input, type Value } from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import {
		valuePaths,
		withKeys,
		type DocumentType,
		type Lookup
	} from '../../../service/document_type/+service.js';
	import AttributePicker from './attribute-picker.svelte';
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
		tables = [],
		more_tables = false,
		disabled,
		on_change
	}: {
		ctx: PageContext;
		checks: Checks;
		sections: DocumentType['sections'];
		tables?: readonly { readonly key: string; readonly name: string }[];
		more_tables?: boolean;
		disabled: boolean;
		on_change(next: Value): void;
	} = $props();
	const t = ctx.t;
	const prefix = $props.id();
	const entriesCtx = $derived(ctx.with({ query: { lookup_entries: 'default' } }));

	const keyedSections = $derived(withKeys(sections));
	const paths = $derived(valuePaths(sections));
	const scalarPaths = $derived(
		paths.filter(({ section }) => !section.repeats).map(({ path }) => path)
	);
	const listHints = $derived(
		keyedSections
			.filter((section) => section.repeats && section.fields.length > 0)
			.map(
				(section) => `${section.key}.all(r, ${section.fields.map((f) => `r.${f.key}`).join(' / ')})`
			)
	);
	const values = $derived(
		paths.map(({ path, section, field }) => ({
			value: path,
			label: field.title,
			group: section.title
		}))
	);
	const namedTables = $derived(tables.map((table) => ({ value: table.key, label: table.name })));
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

{#snippet text(id: string, label: string, value: string, change: (next: string) => void)}
	<FieldControl {id} {label}>
		<Input
			{id}
			{value}
			aria-label={label}
			{disabled}
			oninput={(event) => change(event.currentTarget.value)}
		/>
	</FieldControl>
{/snippet}

{#snippet severity(
	id: string,
	value: 'error' | 'warning',
	change: (next: 'error' | 'warning') => void
)}
	<FieldControl {id} label={t('type.severity')}>
		<Combobox
			{id}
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

{#snippet rule(one: Rule, change: (next: Rule) => void, index: number)}
	{@const base = `${prefix}-rule-${index}`}
	<Grid minimum="compact" align="end">
		{@render text(`${base}-name`, t('type.rule'), one.name, (name) => change({ ...one, name }))}
		<FieldControl id={`${base}-formula`} label={t('type.formula')}>
			<Editor
				{ctx}
				id={`${base}-formula`}
				name={`rules.${index}.formula`}
				kind={{ kind: 'text', format: 'cel', optional: true }}
				value={one.formula || null}
				{disabled}
				on_change={(next) => change({ ...one, formula: typeof next === 'string' ? next : '' })}
			/>
		</FieldControl>
		{@render severity(`${base}-severity`, one.severity, (next) =>
			change({ ...one, severity: next })
		)}
	</Grid>
{/snippet}

{#snippet tablesNote()}
	<p class="text-meta">{t('type.tables_more', { count: tables.length })}</p>
{/snippet}

{#snippet lookup(one: Lookup, change: (next: Lookup) => void, index: number)}
	{@const base = `${prefix}-lookup-${index}`}
	<Grid minimum="compact" align="end">
		{@render text(`${base}-name`, t('type.rule'), one.name, (name) => change({ ...one, name }))}
		<FieldControl id={`${base}-value`} label={t('type.value')}>
			<Combobox
				id={`${base}-value`}
				options={values}
				value={one.value}
				aria-label={t('type.value')}
				{disabled}
				on_change={(next) => change({ ...one, value: next ?? '' })}
			/>
		</FieldControl>
		<FieldControl id={`${base}-compare`} label={t('type.compare')}>
			<Combobox
				id={`${base}-compare`}
				options={compares}
				value={one.compare}
				aria-label={t('type.compare')}
				{disabled}
				on_change={(next) => {
					if (next !== null) change({ ...one, compare: next });
				}}
			/>
		</FieldControl>
		<FieldControl id={`${base}-table`} label={t('models.lookup_tables.singular')}>
			<Combobox
				id={`${base}-table`}
				options={namedTables}
				value={one.table}
				{...one.table === '' ? {} : { display: one.table }}
				{...more_tables ? { footer: tablesNote } : {}}
				aria-label={t('models.lookup_tables.singular')}
				{disabled}
				on_change={(next) => change({ ...one, table: next ?? '' })}
			/>
		</FieldControl>
		<FieldControl id={`${base}-code`} label={t('type.code')} help={t('type.code_help')}>
			<Combobox
				id={`${base}-code`}
				options={values}
				value={one.code}
				aria-label={t('type.code')}
				{disabled}
				on_change={(next) => change({ ...one, code: next ?? '' })}
			/>
		</FieldControl>
		{#if one.compare !== 'listed'}
			<FieldControl id={`${base}-attribute`} label={t('type.attribute')}>
				{#if entriesCtx !== null}
					<AttributePicker
						ctx={entriesCtx}
						id={`${base}-attribute`}
						table={one.table}
						value={one.attribute ?? null}
						{disabled}
						on_change={(next) => change({ ...one, attribute: next })}
					/>
				{:else}
					<Input
						id={`${base}-attribute`}
						value={one.attribute ?? ''}
						aria-label={t('type.attribute')}
						{disabled}
						oninput={(event) => change({ ...one, attribute: event.currentTarget.value || null })}
					/>
				{/if}
			</FieldControl>
		{/if}
		{#if one.compare === 'within_percent'}
			<FieldControl id={`${base}-percent`} label={t('type.percent')}>
				<Input
					id={`${base}-percent`}
					type="number"
					inputmode="decimal"
					step="any"
					min="0"
					value={one.percent ?? ''}
					aria-label={t('type.percent')}
					{disabled}
					oninput={(event) => {
						const raw = event.currentTarget.value.trim();
						if (raw === '') {
							change({ ...one, percent: null });
							return;
						}
						const percent = Number(raw.replace(',', '.'));
						if (Number.isFinite(percent)) change({ ...one, percent });
					}}
				/>
			</FieldControl>
		{/if}
		{@render severity(`${base}-severity`, one.severity, (next) =>
			change({ ...one, severity: next })
		)}
	</Grid>
{/snippet}

{#snippet question(one: Question, change: (next: Question) => void, index: number)}
	{@const base = `${prefix}-question-${index}`}
	<Grid minimum="compact" align="end">
		{@render text(`${base}-name`, t('type.rule'), one.name, (name) => change({ ...one, name }))}
		{@render text(`${base}-question`, t('type.question'), one.question, (next) =>
			change({ ...one, question: next })
		)}
		{@render severity(`${base}-severity`, one.severity, (next) =>
			change({ ...one, severity: next })
		)}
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
		{#if !disabled && (scalarPaths.length > 0 || listHints.length > 0)}
			<Stack gap="xs">
				{#if scalarPaths.length > 0}
					<p class="text-meta">
						{t('type.formula_names')}
						<code>{scalarPaths.join(', ')}</code>
					</p>
				{/if}
				{#if listHints.length > 0}
					<p class="text-meta">
						{t('type.formula_list_hint')}
						<code>{listHints.join('; ')}</code>
					</p>
				{/if}
			</Stack>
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
