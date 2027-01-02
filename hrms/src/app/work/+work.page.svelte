<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell, Cluster } from '@norbital-ai/ui/layout';
	import { EmptyState, TimeInput } from '@norbital-ai/ui';
	import { observe_once } from '@norbital-ai/ui/effect';
	import { DateTime, Effect } from 'effect';
	import CompanyScope from '../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../lib/ui/scopes/company_scope.svelte.js';
	import MonthBoard from './month_board.svelte';
	let { ctx }: { ctx: AppPageContext<'work', 'work'> } = $props();
	// HR and managers choose any company they read and see its whole board; supervisors and team leaders see their own company's schedule
	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
			schedule: ['supervisor', 'team_leader']
		})
	);
	const scope = companyScope({
		t: ctx.t,
		query: () => (mode.kind === 'hr' ? mode.ctx.query : null)
	});
	const ownEntities = $derived(
		mode.kind === 'schedule'
			? mode.ctx.query.entity({
					name: 'self_service',
					order_by: { name: 'asc' },
					limit: 50
				})
			: null
	);
	const company = $derived(
		mode.kind === 'hr' ? scope.company : (ownEntities?.current?.rows[0] ?? null)
	);
	const clock = ctx.clock('day');
	const opened = ctx.clock().today;
	const today = $derived(clock.today);
	// Do not display the previous company's board across a transfer or exit while permission is rechecked.
	const renewal = observe_once(() => {
		const date = today;
		return mode.kind === 'schedule' && date !== opened ? ctx.refresh().pipe(Effect.as(date)) : null;
	});
	let month = $state<string>(String(opened).slice(0, 7));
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
	{#snippet actions()}<Cluster gap="sm" align="center">
			<div class="min-w-0 max-w-44 flex-1 basis-36" {@attach ctx.ui.landmarks?.anchor('month')}>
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
			{#if mode.kind === 'hr'}<CompanyScope {ctx} {scope} landmark="company" />{/if}
		</Cluster>{/snippet}
	{#if mode.kind === 'schedule' && ownEntities?.error != null}
		<p class="text-sm text-destructive" role="alert">{ownEntities.error.message}</p>
	{:else if mode.kind === 'schedule' && today !== opened && renewal.current !== today}
		{#if renewal.error}
			<p role="alert" class="text-sm text-destructive">{renewal.error.message}</p>
		{/if}
	{:else if company !== null}
		{#key company.id}
			<MonthBoard
				{ctx}
				{company}
				{from}
				{to}
				today={String(today)}
				scheduleMode={mode.kind === 'schedule'}
			/>
		{/key}
	{:else if mode.kind === 'hr' || ownEntities?.current !== undefined}
		<div data-tour-prerequisite>
			<EmptyState title={ctx.t('roster.no_company')} hint={ctx.t('roster.no_company_hint')} />
		</div>
	{/if}
</AppShell>
