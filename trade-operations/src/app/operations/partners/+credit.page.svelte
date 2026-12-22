<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, EmptyState, InputGroup, Table, type Row } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import ReleaseApproval from '../../../lib/ui/release-approval.svelte';
	import ReportScope from '../../../lib/ui/report-scope.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const hasReleases = $derived(Boolean(ctx.catalog?.credit_releases));
	const commercialReleases = $derived(ctx.catalog?.credit_releases?.output === undefined);
	// active is a delivery Kingdee still holds, whatever was said of it here; the rest was audited, voided or let go
	const scopes = {
		active: { source_status: { eq: 'blocked' } },
		finished: { source_status: { in: ['released', 'cleared', 'withdrawn', 'bypassed'] } },
		all: {}
	} as const;
	const scopeNames = ['active', 'finished', 'all'] as const;
	let scope = $state<(typeof scopeNames)[number]>('active');
	const approval = $derived({
		field: 'approval_status',
		label: ctx.t('models.credit_releases.fields.approval_status'),
		cell: approvalCell
	} as const);
	const releaseColumns = $derived([
		'bill_number',
		'party',
		'order',
		'source_status',
		approval,
		'block_reasons',
		...(commercialReleases ? (['bill_amount'] as const) : []),
		'route',
		...(commercialReleases ? (['raise_to'] as const) : []),
		'released_by',
		'observed_at'
	] as const);
</script>

{#snippet approvalCell({ row }: { row: Row })}<ReleaseApproval {ctx} {row} />{/snippet}
{#snippet scopeBar()}
	<ReportScope label={ctx.t('reports.scope.filters')}>
		<InputGroup label={ctx.t('component.scope_show')} for="releases-scope">
			<Combobox
				id="releases-scope"
				searchable={false}
				value={scope}
				options={scopeNames.map((value) => ({
					value,
					label: ctx.t(`component.release_scope.${value}`)
				}))}
				on_change={(next) => {
					scope = scopeNames.find((name) => name === next) ?? scope;
				}}
			/>
		</InputGroup>
	</ReportScope>
{/snippet}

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
				where={scopes[scope]}
				landmark="releases"
				columns={releaseColumns}
				toolbar={{
					title: ctx.t('component.credit_exceptions'),
					description: ctx.t('reports.credit.releases_scope'),
					new: false,
					trailing: scopeBar
				}}
			>
				{#snippet empty()}
					<EmptyState
						title={ctx.t(
							scope === 'active'
								? 'reports.credit.releases_none_active'
								: 'reports.credit.releases_empty'
						)}
					/>
				{/snippet}
			</Table>
		</Stack>
	{:else}
		<EmptyState title={ctx.t('reports.credit.releases_empty')} />
	{/if}
</AppShell>
