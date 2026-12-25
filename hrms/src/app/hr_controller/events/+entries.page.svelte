<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	/** What a company's payroll prices beyond the contract: leave, claims, ad hoc entries and loans, each on its own tab. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState, open_record, Table, Tabs } from '@norbital-ai/ui';
	import {
		LEAVE_APART,
		LEAVE_SPAN,
		leaveDates,
		leaveDatesOf
	} from '../../../lib/ui/leave_dates.js';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import PaidBadge from '../../../lib/ui/payroll/paid_badge.svelte';
	import CompanyScope from '../../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';

	let { ctx }: { ctx: PageContext } = $props();
	const clock = ctx.clock('day');
	const scope = companyScope(ctx);
	const stints = stintNames(ctx, () => scope.id);
	const manages = canManageHr(ctx);

	const apart = $derived(
		scope.id === null
			? null
			: ctx.query({
					leave_catalog_entry: {
						where: { employment_id: { is: { entity_id: { eq: scope.id } } }, ...LEAVE_APART },
						...LEAVE_SPAN
					}
				})
	);
	const datesApart = $derived(
		apart?.current === undefined ? null : leaveDatesOf(ctx, apart.current.leave_catalog_entry.rows)
	);
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

{#snippet paidCell({ value }: { value: unknown })}<PaidBadge paid={value != null} {ctx} />{/snippet}

{#snippet dates({
	row,
	value
}: {
	row: { readonly id: string };
	value: readonly { readonly [field: string]: unknown }[] | undefined;
})}{#if datesApart !== null}{datesApart.get(row.id) ?? leaveDates(ctx, value ?? [])}{/if}{/snippet}

<AppShell
	title={ctx.t('app.entries.title')}
	description={ctx.t('app.entries.description')}
	icon="lucide:list-checks"
	variant="full"
>
	{#snippet actions()}<CompanyScope {ctx} {scope} landmark="company" />{/snippet}
	{#if scope.id === null}
		{#if !scope.unknown}<EmptyState title={ctx.t('app.events.empty_scope')} />{/if}
	{:else}
		{@const entity_id = scope.id}
		{#snippet leave()}<Table
				landmark="list"
				{ctx}
				of="leave_catalog_entry"
				key="leave-requests"
				where={{ employment_id: { is: { entity_id: { eq: entity_id } } } }}
				order_by={{ created_at: 'desc' }}
				toolbar={{
					new: manages ? () => open_record('leave_catalog_entry', 'new') : false,
					title: ctx.t('v2.leave_requests'),
					description: ctx.t('v2.leave_help'),
					context: { entity_id }
				}}
				columns={[
					{ field: 'employment_id', cell: who },
					{ field: 'catalog_code', kind: CODE_KIND },
					{ field: 'leave_catalog_entry_day', label: ctx.t('leave.dates'), cell: dates }
				]}
			/>{/snippet}
		{#snippet claims()}<Table
				landmark="list"
				{ctx}
				of="claim_catalog_entry"
				key="claim_catalog_entry"
				where={{ employment_id: { is: { entity_id: { eq: entity_id } } } }}
				order_by={{ incurred_on: 'desc' }}
				toolbar={{
					new: manages
						? () =>
								open_record('claim_catalog_entry', 'new', {
									values: { incurred_on: clock.today }
								})
						: false,
					title: ctx.t('app.claims.title'),
					description: ctx.t('app.claims.description'),
					context: { entity_id }
				}}
				columns={[
					{ field: 'employment_id', cell: who },
					{ field: 'catalog_code', kind: CODE_KIND },
					'quantity',
					'incurred_on',
					{ field: 'payroll_run_id', cell: paidCell }
				]}
			/>{/snippet}
		{#snippet adhoc()}<Table
				landmark="list"
				{ctx}
				of="adhoc_catalog_entry"
				key="adhoc_catalog_entry"
				where={{ employment_id: { is: { entity_id: { eq: entity_id } } } }}
				order_by={{ incurred_on: 'desc' }}
				toolbar={{
					new: manages ? () => open_record('adhoc_catalog_entry', 'new') : false,
					title: ctx.t('app.adhoc.title'),
					description: ctx.t('app.adhoc.description'),
					context: { entity_id }
				}}
				columns={[
					{ field: 'employment_id', cell: who },
					{ field: 'catalog_code', kind: CODE_KIND },
					'description',
					'quantity',
					'incurred_on',
					{ field: 'payroll_run_id', cell: paidCell }
				]}
			/>{/snippet}
		{#snippet loans()}<Table
				landmark="list"
				{ctx}
				of="loan_catalog_entry"
				key="loans"
				where={{ employment_id: { is: { entity_id: { eq: entity_id } } } }}
				order_by={{ created_at: 'desc' }}
				toolbar={{
					new: manages ? () => open_record('loan_catalog_entry', 'new') : false,
					title: ctx.t('app.loans.title'),
					description: ctx.t('v2.loans_help'),
					context: { entity_id }
				}}
				columns={[
					{ field: 'employment_id', cell: who },
					{ field: 'catalog_code', kind: CODE_KIND },
					'quantity',
					'repayment_period'
				]}
			/>{/snippet}
		<Tabs
			landmark="tabs"
			tabs={[
				{
					name: 'leave',
					title: ctx.t('app.leave.title'),
					icon: 'lucide:calendar-check-2',
					body: leave
				},
				{
					name: 'claims',
					title: ctx.t('app.claims.title'),
					icon: 'lucide:receipt-text',
					body: claims
				},
				{
					name: 'adhoc',
					title: ctx.t('app.adhoc.title'),
					icon: 'lucide:hand-coins',
					body: adhoc
				},
				{
					name: 'loans',
					title: ctx.t('app.loans.title'),
					icon: 'lucide:landmark',
					body: loans
				}
			]}
		/>
	{/if}
</AppShell>
