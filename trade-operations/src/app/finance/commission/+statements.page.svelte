<script lang="ts">
	// Company & team commission runs, closings, statements, and exceptions under Finance → Commission.
	// Personal "My Commission" lives expandable right on Dashboard.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { commissionScopes } from '../../../lib/commission-report.svelte.js';
	import CommissionBoard from '../../../lib/ui/commission-board.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const canOversee = $derived(commissionScopes(ctx).includes('everyone'));
</script>

<AppShell
	description={ctx.t('app.commission.description')}
	icon="lucide:hand-coins"
	title={ctx.t('component.commission')}
	variant="full"
>
	{#if !canOversee}
		<EmptyState title={ctx.t('component.reports_access')} />
	{:else}
		<CommissionBoard {ctx} of="everyone" />
	{/if}
</AppShell>
