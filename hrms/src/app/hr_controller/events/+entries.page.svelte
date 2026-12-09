<script lang="ts">
	/** What a company's payroll prices beyond the contract: leave, claims, ad hoc entries and loans, each on its own tab. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState, Tabs } from '@norbital-ai/ui';
	import CompanyScope from '../../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';
	import LeaveTab from './leave_tab.svelte';
	import ClaimsTab from './claims_tab.svelte';
	import AdhocTab from './adhoc_tab.svelte';
	import LoansTab from './loans_tab.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const scope = companyScope(ctx);
	const stints = stintNames(ctx, () => scope.id);
	const laws = pageLaws(ctx, () => (scope.company == null ? [] : [scope.company.settings_code]));
</script>

<AppShell
	title={ctx.t('app.entries.title')}
	description={ctx.t('app.entries.description')}
	icon="lucide:list-checks"
	variant="full"
>
	{#snippet actions()}<CompanyScope {ctx} {scope} landmark="company" />{/snippet}
	{#if scope.id === null}
		<EmptyState title={ctx.t('app.events.empty_scope')} />
	{:else}
		{@const companyId = scope.id}
		{#snippet leave()}<LeaveTab {ctx} {scope} {stints} {laws} {companyId} />{/snippet}
		{#snippet claims()}<ClaimsTab {ctx} {scope} {stints} {laws} {companyId} />{/snippet}
		{#snippet adhoc()}<AdhocTab {ctx} {scope} {stints} {laws} {companyId} />{/snippet}
		{#snippet loans()}<LoansTab {ctx} {scope} {stints} {laws} {companyId} />{/snippet}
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
