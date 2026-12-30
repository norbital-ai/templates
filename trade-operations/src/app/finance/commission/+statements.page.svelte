<script lang="ts">
	// Company & team commission runs, closings, statements, and exceptions under Finance → Commission.
	// Personal "My Commission" lives expandable right on Dashboard.
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import CommissionBoard from '../../../lib/ui/commission-board.svelte';

	let { ctx }: { ctx: AppPageContext<'finance/commission', 'statements'> } = $props();
</script>

<AppShell
	description={ctx.t('app.commission.description')}
	icon="lucide:hand-coins"
	title={ctx.t('component.commission')}
	variant="full"
>
	<CommissionBoard {ctx} of="everyone" />
</AppShell>
