<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState, TimeInput } from '@norbital-ai/ui';
	import { DateTime } from 'effect';
	import CompanyScope from '../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../lib/ui/scopes/company_scope.svelte.js';
	import MonthBoard from '../../lib/ui/roster/month_board.svelte';
	let { ctx }: { ctx: PageContext } = $props();
	const FULL_BOARD = [
		'hr_controller',
		'entity_hr_controller',
		'hr_manager',
		'senior_management',
		'manager'
	] as const;
	// HR and managers choose any company they read and see its whole board; supervisors and team leaders see their own company's schedule
	const board =
		(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
		FULL_BOARD.some((policy) => ctx.policies.includes(policy))
			? { kind: 'scoped' as const, scope: companyScope(ctx) }
			: {
					kind: 'own' as const,
					entities: ctx.query({
						entity: {
							output: 'self_service',
							fields: ['name', 'settings_code', 'time_zone'],
							order_by: { name: 'asc' },
							limit: 50
						}
					})
				};
	const company = $derived(
		board.kind === 'scoped' ? board.scope.company : (board.entities.current?.entity.rows[0] ?? null)
	);
	const today = ctx.clock().today;
	let month = $state<string>(String(today).slice(0, 7));
	const from = $derived(`${month}-01`);
	const to = $derived(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(from), 'month'))
	);
</script>

<AppShell
	title={ctx.t('app.work.title')}
	description={ctx.t('v2.work_help')}
	icon="lucide:calendar-clock"
>
	{#snippet actions()}<div class="w-44" {@attach ctx.ui.landmarks?.anchor('month')}>
			<TimeInput
				{ctx}
				of="date"
				precision="month"
				value={`${month}-01`}
				on_change={(date: string | null) => {
					if (date != null) month = date.slice(0, 7);
				}}
			/>
		</div>
		{#if board.kind === 'scoped'}<CompanyScope
				{ctx}
				scope={board.scope}
				landmark="company"
			/>{/if}{/snippet}
	{#if board.kind === 'own' && board.entities.error != null}
		<p class="text-sm text-destructive" role="alert">{board.entities.error.message}</p>
	{:else if company !== null}
		<MonthBoard
			{ctx}
			{company}
			{from}
			{to}
			today={String(today)}
			scheduleMode={board.kind === 'own'}
		/>
	{:else if board.kind === 'scoped' || board.entities.current !== undefined}
		<div data-tour-prerequisite>
			<EmptyState title={ctx.t('roster.no_company')} hint={ctx.t('roster.no_company_hint')} />
		</div>
	{/if}
</AppShell>
