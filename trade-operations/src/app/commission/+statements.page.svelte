<script lang="ts">
	// Commission, as payslips are: each salesperson's own, and everyone's for managers and Finance.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Tabs } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { commissionScopes, type CommissionScope } from '../../lib/commission-report.svelte.js';
	import CommissionBoard from './commission-board.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const scopes = $derived(commissionScopes(ctx));
	let chosen = $state<CommissionScope | null>(null);
	const scope = $derived(scopes.find((name) => name === chosen) ?? scopes[0] ?? null);
</script>

{#snippet mine()}<CommissionBoard {ctx} of="mine" />{/snippet}
{#snippet everyone()}<CommissionBoard {ctx} of="everyone" />{/snippet}

<AppShell
	description={ctx.t('app.commission.description')}
	icon="lucide:hand-coins"
	title={ctx.t('component.commission')}
	variant="full"
>
	{#if scope === null}
		<EmptyState title={ctx.t('component.reports_access')} />
	{:else}
		<Stack size="fill" gap="sm">
			<Tabs
				value={scope}
				on_value_change={(next) => (chosen = scopes.find((name) => name === next) ?? null)}
				tabs={scopes.map((name) => ({
					name,
					title: ctx.t(`commission.of.${name}`),
					body: name === 'mine' ? mine : everyone
				}))}
			/>
		</Stack>
	{/if}
</AppShell>
