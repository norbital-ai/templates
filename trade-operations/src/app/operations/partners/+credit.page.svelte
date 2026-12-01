<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import KingdeeStatusBanner from '../../../lib/ui/kingdee-status-banner.svelte';
	import CreditExceptions from './credit-exceptions.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const hasCredit = $derived(
		Boolean(ctx.catalog?.credit_snapshots || ctx.catalog?.credit_releases)
	);
</script>

<AppShell
	description={ctx.t('reports.credit.scope')}
	icon="lucide:shield-alert"
	title={ctx.t('component.credit_exceptions')}
	variant="full"
>
	{#if hasCredit}
		<Stack size="fill" gap="sm">
			<KingdeeStatusBanner {ctx} />
			<CreditExceptions {ctx} />
		</Stack>
	{:else}
		<EmptyState title={ctx.t('reports.credit.empty')} />
	{/if}
</AppShell>
