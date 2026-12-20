<script lang="ts">
	// What a list shows in place of its rows: why it failed, the rows' own shape while they load, or that there are none.
	// It sits in the table's `empty`, so the table, its toolbar and everything above it stay where they are.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, TableSkeleton } from '@norbital-ai/ui';

	let {
		ctx,
		failure = null,
		loading,
		title,
		hint
	}: {
		ctx: PageContext;
		failure?: string | null;
		loading: boolean;
		title: string;
		hint?: string;
	} = $props();
</script>

{#if failure !== null}
	<EmptyState tone="danger" title={failure} />
{:else if loading}
	<div
		class="flex min-h-0 flex-1 flex-col"
		aria-busy="true"
		aria-label={ctx.t('component.reports_loading')}
	>
		<TableSkeleton />
	</div>
{:else}
	<EmptyState {title} {...hint === undefined ? {} : { hint }} />
{/if}
