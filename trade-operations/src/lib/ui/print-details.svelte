<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, FieldControl, Input, Textarea } from '@norbital-ai/ui';
	import { Cluster } from '@norbital-ai/ui/layout';
	import type { Id } from '@norbital-ai/fuselage';
	import {
		type PrintValues,
		printChoices,
		printValueLimit,
		orderedPrintValues
	} from '../print-details.js';

	type CommonProps = {
		layout: Id<'document_templates'> | null | undefined;
		scope: 'order' | 'line';
		value: PrintValues | null | undefined;
		id?: string;
		ctx: PageContext;
	};
	type Props =
		| (CommonProps & {
				mode: 'edit';
				on_change: (value: PrintValues) => void;
				disabled?: boolean;
		  })
		| (CommonProps & {
				mode: 'readonly';
				on_change?: never;
				disabled?: never;
		  });

	let props: Props = $props();

	const fallbackId = $props.id();
	const selection = $derived(
		props.layout
			? props.ctx.query({
					document_templates: {
						where: { id: { eq: props.layout }, status: { eq: 'published' } },
						fields: ['print_fields', 'locale'],
						limit: 1
					}
				})
			: null
	);
	const template = $derived(selection?.current?.document_templates.rows[0]);
	const fields = $derived(template?.print_fields?.filter((f) => f.scope === props.scope) ?? []);
	// a reader of another language than the layout's sees its translations; the document prints the values
	const translated = $derived(
		Boolean(template) && (props.ctx.locale.startsWith('zh') ? 'zh' : 'en') !== template?.locale
	);
	const label = (field: (typeof fields)[number]) =>
		(translated && field.translation) || field.label;
	const shown = (field: (typeof fields)[number], text: string) =>
		(translated && printChoices(field).find(({ value }) => value === text)?.translation) || text;
	const values = $derived<PrintValues>(props.value ?? []);
	const saved = $derived(new Map(values.map(({ key, value }) => [key, value])));

	function change(key: string, nextValue: string) {
		if (props.mode !== 'edit') return;
		props.on_change(
			orderedPrintValues([
				...values.filter((entry) => entry.key !== key),
				{ key, value: nextValue }
			])
		);
	}
</script>

{#if selection?.error}
	<p role="alert" class="text-sm text-destructive">{selection.error.message}</p>
{:else if fields.length}
	<Cluster
		gap="md"
		align="start"
		class="[&>*]:min-w-0 [&>*]:grow [&>*]:basis-[clamp(9rem,calc(50%-0.5rem),12rem)] [&>[data-field-large]]:basis-full"
	>
		{#each fields as field (field.key)}
			{@const fieldId = `${props.id ?? fallbackId}-${field.key}`}
			{@const text = saved.get(field.key) ?? field.default_value ?? ''}
			<FieldControl
				id={fieldId}
				label={label(field)}
				readonly={props.mode !== 'edit'}
				wide={Boolean(field.multiline)}
			>
				{#if props.mode === 'edit'}
					{@const disabled = props.disabled ?? false}
					{#if printChoices(field).length}
						<Combobox
							id={fieldId}
							options={printChoices(field).map(({ value, translation }) => ({
								value,
								label: translated ? translation : value
							}))}
							value={text}
							{disabled}
							on_change={(value) => change(field.key, value ?? '')}
						/>
					{:else if field.multiline}
						<Textarea
							id={fieldId}
							value={text}
							maxlength={printValueLimit}
							rows={3}
							{disabled}
							oninput={(event) => change(field.key, event.currentTarget.value)}
						/>
					{:else}
						<Input
							id={fieldId}
							value={text}
							maxlength={printValueLimit}
							{disabled}
							oninput={(event) => change(field.key, event.currentTarget.value)}
						/>
					{/if}
				{:else}
					<p class="whitespace-pre-wrap break-words text-sm">{shown(field, text) || '—'}</p>
				{/if}
			</FieldControl>
		{/each}
	</Cluster>
{:else if props.scope === 'line'}
	{#if props.mode === 'edit'}
		<p class="text-sm text-muted-foreground">{props.ctx.t('component.no_print_details')}</p>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/if}
