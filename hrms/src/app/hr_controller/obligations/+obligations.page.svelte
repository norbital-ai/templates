<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table, EmptyState, RecordShell, Sheet } from '@norbital-ai/ui';
	import { Effect } from 'effect';
	import { idsOf } from '../../../lib/reads.js';
	import { confirmDone, doneAct } from '../../../data/model/obligation/service/done.js';
	import CompanyScope from '../../../lib/ui/scopes/company_picker.svelte';
	import { companyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	let { ctx }: { ctx: PageContext } = $props();
	const scope = companyScope(ctx);
	const clock = ctx.clock('day');
	let creating = $state(false);
	/** Marks the selected tasks that are still open as done, once the person agrees. */
	const finish = (selected: readonly string[]) =>
		Effect.gen(function* () {
			const { obligation } = yield* ctx.query({
				obligation: {
					where: { id: { in: idsOf('obligation', selected) }, state: { eq: 'OPEN' } },
					fields: ['revision'],
					limit: 1000
				}
			});
			if (obligation.rows.length === 0 || !(yield* confirmDone(ctx))) return undefined;
			return yield* doneAct(ctx, obligation.rows, clock.today);
		});
</script>

<AppShell
	title={ctx.t('app.obligations.title')}
	description={ctx.t('app.obligations.description')}
	icon="lucide:clipboard-check"
>
	{#snippet actions()}<CompanyScope {ctx} {scope} landmark="company" />{/snippet}
	{#if scope.id === null}<EmptyState title={ctx.t('app.events.empty_scope')} />{:else}<Table
			landmark="list"
			{ctx}
			of="obligation"
			key="obligations"
			where={{ entity_id: { eq: scope.id } }}
			order_by={{ due_on: 'asc' }}
			initial_filter={{ state: { eq: 'OPEN' } }}
			toolbar={{
				new: () => (creating = true),
				title: ctx.t('app.obligations.title'),
				actions: [
					{
						icon: 'lucide:circle-check',
						name: ctx.t('obligation.done'),
						description: ctx.t('obligation.done_description'),
						requires_selection: true,
						run: finish
					}
				]
			}}
			columns={['title', 'employee_id', 'due_on', 'state']}
		/>{/if}
</AppShell>
{#if creating && scope.id !== null}<Sheet
		open
		on_open_change={(open) => !open && (creating = false)}
		title={ctx.t('v2.create_duty')}
	>
		<RecordShell
			{ctx}
			of="obligation"
			mode="create"
			values={{ entity_id: scope.id }}
			on_done={() => (creating = false)}
		/>
	</Sheet>{/if}
