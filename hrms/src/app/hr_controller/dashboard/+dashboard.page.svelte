<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState, Table, Tabs, format, singular } from '@norbital-ai/ui';
	import { periodLabel } from '../../../lib/ui/format/period_label.js';
	import CompanyScope from '../../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	let { ctx }: { ctx: AppPageContext<'hr_controller/dashboard', 'dashboard'> } = $props();
	const APPROVAL_MODELS = [
		'leave_catalog_entry',
		'claim_catalog_entry',
		'roster_entry',
		'payroll_run',
		'adhoc_catalog_entry',
		'loan_catalog_entry',
		'loan_catalog_entry_repayment',
		'workplace_case_catalog_entry',
		'work_event',
		'employee_profile',
		'employment',
		'contract_terms',
		'statutory_parameters',
		'dependant',
		'entity',
		'entity_change',
		'pay_group',
		'holiday',
		'shift_definition',
		'shift_pattern',
		'obligation',
		'jurisdiction',
		'jurisdiction_change',
		'statutory_finding',
		'statutory_source'
	] as const;
	const scope = companyScope(ctx);
	const company = $derived(scope.company);
	// what waits on the controller for this company: each tab is one list, and its title counts it (the read's total)
	const openRuns = $derived(
		company === null
			? null
			: ctx.query.payroll_run({
					name: 'row',
					where: { entity_id: { eq: company.id }, state: { ne: 'CLOSED' } },
					limit: 1
				})
	);
	const openDuties = $derived(
		company === null
			? null
			: ctx.query.obligation({
					name: 'row',
					where: { entity_id: { eq: company.id }, state: { eq: 'OPEN' } },
					limit: 1
				})
	);
	const proposed = $derived(
		company === null
			? null
			: ctx.query.statutory_finding({
					name: 'row',
					where: {
						jurisdiction_code: { eq: company.settings_code },
						status: { eq: 'PROPOSED' },
						missing: { is_null: true }
					},
					limit: 1
				})
	);
	// what waits on this person's decision, whatever the company: a held leave, claim or change they may approve
	const requests = ctx.approvals.list();
	const approving = $derived(
		(requests.current ?? [])
			.filter((request) => request.moves.some((move) => move.decision === 'approve'))
			.map((request) => ({
				id: request.id,
				model: request.model,
				record: request.record,
				what: request.label ?? '',
				kind: singular(ctx, request.model),
				by: request.requester.name ?? '',
				at: format({ kind: 'instant' }, request.at, { locale: ctx.locale, zone: ctx.tz })
			}))
	);
	const counted = (title: string, count: number | undefined) =>
		count === undefined ? title : `${title} (${count})`;
</script>

{#snippet periodCell({ value }: { value: unknown })}{periodLabel(
		ctx,
		String(value ?? '')
	)}{/snippet}
{#snippet approvals()}<Table
		landmark="list"
		{ctx}
		of={approving}
		key="dashboard-approvals"
		toolbar={{ new: false, delete: false, title: ctx.t('app.dashboard.approvals') }}
		columns={[
			{ field: 'what', label: ctx.t('app.dashboard.approval_record') },
			{ field: 'kind', label: ctx.t('app.dashboard.approval_kind') },
			{ field: 'by', label: ctx.t('app.dashboard.approval_by') },
			{ field: 'at', label: ctx.t('app.dashboard.approval_at') }
		]}
		on_open={(row) => {
			const model = APPROVAL_MODELS.find((m) => m === row.model);
			if (model !== undefined) ctx.open(model, row.record);
		}}
	/>{/snippet}
{#snippet runs()}{#if company}<Table
			landmark="list"
			{ctx}
			of="payroll_run"
			key="dashboard-runs"
			where={{ entity_id: { eq: company.id }, state: { ne: 'CLOSED' } }}
			order_by={{ pay_date: 'asc' }}
			toolbar={{ new: false, delete: false, title: ctx.t('app.dashboard.runs') }}
			columns={[
				{ field: 'period', label: ctx.t('app.payroll.period'), cell: periodCell },
				'pay_group_id',
				'kind',
				'pay_date'
			]}
		/>{/if}{/snippet}
{#snippet duties()}{#if company}<Table
			landmark="list"
			{ctx}
			of="obligation"
			key="dashboard-duties"
			where={{ entity_id: { eq: company.id }, state: { eq: 'OPEN' } }}
			order_by={{ due_on: 'asc' }}
			toolbar={{ new: false, delete: false, title: ctx.t('app.dashboard.duties') }}
			columns={['title', 'employee_id', 'due_on']}
		/>{/if}{/snippet}
{#snippet law()}{#if company}<Table
			landmark="list"
			{ctx}
			of="statutory_finding"
			key="dashboard-law"
			where={{
				jurisdiction_code: { eq: company.settings_code },
				status: { eq: 'PROPOSED' },
				missing: { is_null: true }
			}}
			order_by={{ announced_on: 'asc' }}
			toolbar={{ new: false, delete: false, title: ctx.t('app.dashboard.law') }}
			columns={['title', 'fit', 'families', 'announced_on']}
		/>{/if}{/snippet}
<AppShell
	title={ctx.t('app.dashboard.title')}
	description={ctx.t('app.dashboard.description')}
	icon="lucide:layout-dashboard"
	variant="full"
>
	{#snippet actions()}<CompanyScope {ctx} {scope} landmark="company" />{/snippet}
	{#if company === null}{#if !scope.unknown}<EmptyState
				title={ctx.t('app.events.empty_scope')}
			/>{/if}{:else}<Tabs
			landmark="tabs"
			tabs={[
				{
					name: 'approvals',
					title: counted(
						ctx.t('app.dashboard.approvals'),
						requests.current === undefined ? undefined : approving.length
					),
					icon: 'lucide:stamp',
					body: approvals
				},
				{
					name: 'runs',
					title: counted(ctx.t('app.dashboard.runs'), openRuns?.current?.total),
					icon: 'lucide:receipt',
					body: runs
				},
				{
					name: 'duties',
					title: counted(ctx.t('app.dashboard.duties'), openDuties?.current?.total),
					icon: 'lucide:clipboard-check',
					body: duties
				},
				{
					name: 'law',
					title: counted(ctx.t('app.dashboard.law'), proposed?.current?.total),
					icon: 'lucide:scale',
					body: law
				}
			]}
		/>{/if}
</AppShell>
