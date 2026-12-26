<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Row } from '@norbital-ai/fuselage';
	import { enum_text, Show } from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { isMessageKey } from './format.js';

	let {
		ctx,
		basis
	}: {
		ctx: PageContext;
		basis: Row<'suspicion_reviews'>['basis'];
	} = $props();
	const t = ctx.t;
	const tk = (key: string) => (isMessageKey(key) ? ctx.t(key) : key);
</script>

{#snippet fact(label: string, value: string | null | undefined, wide = false)}
	<Stack gap="xs" class={wide ? 'col-span-full' : undefined}>
		<dt class="text-label text-muted-foreground">{label}</dt>
		<dd class="text-sm whitespace-pre-wrap break-words">{value || t('component.not_recorded')}</dd>
	</Stack>
{/snippet}

<Grid as="dl" minimum="compact" gap="md">
	{@render fact(t('component.job_title'), basis.assignment.title)}
	{@render fact(t('component.job_nature'), basis.assignment.nature)}
	<Stack gap="xs">
		<dt class="text-label text-muted-foreground">{t('component.scheduled_date')}</dt>
		<dd class="text-sm">
			<Show {ctx} kind={{ kind: 'date' }} value={basis.assignment.scheduled_for} />
		</dd>
	</Stack>
	{@render fact(t('component.site'), basis.site?.name)}
	{@render fact(
		t('models.sites.fields.house_type'),
		basis.site?.house_type
			? enum_text(basis.site.house_type, { t: tk, model: 'sites', field: 'house_type' })
			: null
	)}
	{@render fact(t('component.job_description_scope'), basis.assignment.description, true)}
	{#if basis.assignment.summary}
		{@render fact(t('component.completion_summary'), basis.assignment.summary, true)}
	{/if}
</Grid>
