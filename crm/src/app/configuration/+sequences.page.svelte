<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'configuration', 'sequences'> } = $props();
	const t = ctx.t;
</script>

{#snippet stepsCell({ value }: { value?: readonly unknown[] | undefined })}
	<span class="tabular-nums">
		{value === undefined ? '—' : t('sequences.step_count', { count: value.length })}
	</span>
{/snippet}

<AppShell
	icon="lucide:list-ordered"
	title={t('sequences.title')}
	description={t('sequences.description')}
>
	<Table
		{ctx}
		of="sequences"
		landmark="sequences"
		toolbar={{ title: false }}
		order_by={{ name: 'asc' }}
		columns={['name', { field: 'steps', cell: stepsCell }]}
	/>
</AppShell>
