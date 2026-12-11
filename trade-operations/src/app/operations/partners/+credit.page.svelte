<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Table, type Row } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import ReleaseApproval from '../../../lib/ui/release-approval.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const hasReleases = $derived(Boolean(ctx.catalog?.credit_releases));
	const commercialReleases = $derived(ctx.catalog?.credit_releases?.output === undefined);
	const approval = $derived({
		field: 'approval_status',
		label: ctx.t('models.credit_releases.fields.approval_status'),
		cell: approvalCell
	} as const);
	const releaseColumns = $derived(
		commercialReleases
			? ([
					'bill_number',
					'party',
					'order',
					'source_status',
					approval,
					'bill_amount',
					'credit_limit',
					'credit_used',
					'over_limit',
					'overdue_days',
					'route',
					'temp_bump_status',
					'temp_bump_amount',
					'temp_bump_days',
					'proposed_limit',
					'released_by',
					'observed_at'
				] as const)
			: ([
					'bill_number',
					'party',
					'order',
					'source_status',
					approval,
					'route',
					'released_by',
					'observed_at'
				] as const)
	);
</script>

{#snippet approvalCell({ row }: { row: Row })}<ReleaseApproval {ctx} {row} />{/snippet}

<AppShell
	description={ctx.t('reports.credit.releases_scope')}
	icon="lucide:shield-alert"
	title={ctx.t('component.credit_exceptions')}
	variant="full"
>
	{#snippet actions()}
		<KingdeeStatusBadge {ctx} />
	{/snippet}
	{#if hasReleases}
		<Stack size="fill" gap="sm">
			<Table
				{ctx}
				layout="grid"
				of="credit_releases"
				landmark="releases"
				columns={releaseColumns}
				toolbar={{
					title: ctx.t('component.credit_exceptions'),
					description: ctx.t('reports.credit.releases_scope'),
					new: false
				}}
			>
				{#snippet empty()}<EmptyState title={ctx.t('reports.credit.releases_empty')} />{/snippet}
			</Table>
		</Stack>
	{:else}
		<EmptyState title={ctx.t('reports.credit.releases_empty')} />
	{/if}
</AppShell>
