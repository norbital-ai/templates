<script lang="ts">
	import type { UiContext } from '@norbital-ai/ui';
	import { FilterEditor, Surface, type FilterValue } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';

	type Json = NonNullable<FilterValue['where']>;
	type Read = {
		readonly model: string;
		readonly filter: FilterValue;
		readonly id: string | null;
		readonly limit: number | null;
		readonly fields: string | null;
	};
	let { ctx, value }: { ctx: UiContext; value: unknown } = $props();
	/** Outside a page (no view client) a text is named by its message key. */
	const t = (key: string, vars?: Readonly<Record<string, string | number>>) =>
		ctx.ui.fuselage?.t(key, vars) ?? key;

	const isRecord = (input: unknown): input is Record<string, unknown> =>
		input !== null && typeof input === 'object' && !Array.isArray(input);
	const isJson = (input: unknown): input is Json => {
		if (
			input === null ||
			typeof input === 'string' ||
			typeof input === 'number' ||
			typeof input === 'boolean'
		)
			return true;
		if (Array.isArray(input)) return input.every((item) => isJson(item));
		return isRecord(input) && Object.values(input).every((item) => isJson(item));
	};
	const reads = $derived.by((): readonly Read[] => {
		if (!isRecord(value)) return [];
		return Object.entries(value).flatMap(([model, spec]) => {
			if (!isRecord(spec)) return [];
			const where = isJson(spec.where) && isRecord(spec.where) ? spec.where : null;
			const held = where === null ? null : where.id;
			const id =
				held !== null && isRecord(held) && isRecord(held.eq) && typeof held.eq.var === 'string'
					? held.eq.var
					: typeof held === 'string'
						? held
						: null;
			const rest =
				where === null
					? null
					: Object.fromEntries(Object.entries(where).filter(([key]) => key !== 'id'));
			return [
				{
					model,
					filter: {
						...(rest !== null && Object.keys(rest).length > 0 ? { where: rest } : {}),
						...(isJson(spec.order_by) ? { order_by: spec.order_by } : {})
					},
					id,
					limit: typeof spec.limit === 'number' ? spec.limit : null,
					fields:
						spec.fields === 'all'
							? t('component.all_fields')
							: Array.isArray(spec.fields)
								? spec.fields.map(String).join(', ')
								: null
				}
			];
		});
	});
	// the rule reads typed variables (`ctx.entry`, `ctx.subject`, …); the filter UI only needs their labels
	const variables = {
		presets: [
			'ctx.entry',
			'ctx.subject',
			'ctx.subject.employment',
			'ctx.subject.employer',
			'ctx.run',
			'ctx.lookup',
			'ctx.reads',
			'ctx.subtotals',
			'ctx.balances',
			'ctx.statutory',
			'ctx.as_of',
			'ctx.today'
		],
		validate: () => undefined
	};
</script>

{#if reads.length === 0}
	<p class="text-sm text-muted-foreground">
		{t('component.no_reads')}
	</p>
{:else}
	<Stack gap="sm">
		{#each reads as read (read.model)}
			<Surface tone="card" padding="none" radius="control">
				<div class="flex items-center justify-between gap-3 border-b border-border/70 px-3 py-2">
					<code class="font-mono text-xs">{read.model}</code>
					{#if read.limit !== null}<span class="text-xs text-muted-foreground">
							{t('component.rows', { count: read.limit })}
						</span>{/if}
				</div>
				<div class="grid gap-2 p-3">
					{#if read.fields !== null}<div class="flex items-center gap-2 text-xs">
							<span class="text-muted-foreground">
								{t('component.fields')}
							</span>
							<span class="font-mono">{read.fields}</span>
						</div>{/if}
					{#if read.id !== null}<div class="flex items-center gap-2 text-xs">
							<span class="text-muted-foreground">
								{t('component.id')}
							</span>
							<code class="rounded-sm bg-muted px-1.5 py-0.5 font-mono">{read.id}</code>
						</div>{/if}
					{#if read.filter.where !== undefined || read.filter.order_by !== undefined}<FilterEditor
							{ctx}
							model={read.model}
							value={read.filter}
							readonly
							{variables}
						/>{/if}
				</div>
			</Surface>
		{/each}
	</Stack>
{/if}
