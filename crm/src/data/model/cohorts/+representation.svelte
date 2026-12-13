<script lang="ts">
	/**
	 * A cohort: its sequence, status and progress counts; Launch pushes the sequence to Apollo and enrols the
	 * members, Sync brings their progress back (Norbius asks before either). Members are added in bulk while
	 * it is a draft or after launch (Launch again enrols the new ones); a lead in another active cohort is refused.
	 */
	import RunProgress from '../../../lib/RunProgress.svelte';
	import { Effect } from 'effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { RecordView } from '@norbital-ai/ui';
	import { Button, RecordShell, RunStatus, Sheet, Table, use_act } from '@norbital-ai/ui';
	let { view, ctx }: { view: RecordView<'cohorts'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const fields = [
		'name',
		'sequence',
		'status',
		'launched_at',
		'synced_at',
		'member_count',
		'replied_count',
		'meeting_count',
		'stopped_count'
	] as const;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	let adding = $state(false);
	let activeRun = $state<{
		readonly automation: 'launch_cohort' | 'sync_cohort';
		readonly id: string;
	} | null>(null);
	const act = use_act(ctx);
	const start = (which: 'launch_cohort' | 'sync_cohort') => {
		if (record === null) return;
		const handle = ctx.run(which, { cohort: record.id });
		activeRun = { automation: which, id: handle.id };
		act.run(handle);
	};
</script>

{#snippet header()}
	{#if record && record.status !== 'done'}
		<Button onclick={() => start('launch_cohort')} disabled={act.pending}>
			{t(record.status === 'draft' ? 'cohorts.launch' : 'cohorts.enrol_new')}
		</Button>
	{/if}
	{#if record?.apollo_sequence_id}
		<Button variant="outline" onclick={() => start('sync_cohort')} disabled={act.pending}>
			{t('cohorts.sync')}
		</Button>
	{/if}

	<RunProgress label={t('models.companies.fields.progress')} run={activeRun?.id ?? null}>
		{#if activeRun !== null}<RunStatus
				{ctx}
				automation={activeRun.automation}
				run={activeRun.id}
			/>{/if}
	</RunProgress>
{/snippet}
{#snippet members()}
	{#if record}<Table
			{ctx}
			of="cohort_members"
			key="cohort-members"
			toolbar={{ new: record.status === 'done' ? false : () => (adding = true) }}
			where={{ cohort: { eq: record.id } }}
			columns={[
				'contact',
				'company',
				'enrolled_on',
				'step',
				'replied',
				'meeting_booked',
				'stopped',
				'projects_sent'
			]}
		/>{/if}
{/snippet}
{#if record === null}
	<RecordShell
		{ctx}
		of="cohorts"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={['name', 'sequence']}
	/>
{:else}
	<RecordShell
		{ctx}
		of="cohorts"
		id={record.id}
		{fields}
		sections={[
			{
				name: 'cohort',
				icon: 'lucide:users-round',
				title: t('models.cohorts.singular'),
				hint: t('cohorts.apollo_hint'),
				fields: ['name', 'sequence', 'status', 'launched_at', 'synced_at']
			},
			{
				name: 'counts',
				icon: 'lucide:chart-column',
				title: t('cohorts.counts'),
				fields: ['member_count', 'replied_count', 'meeting_count', 'stopped_count']
			}
		]}
		actions={header}
		tabs={[
			{
				name: 'members',
				title: t('cohorts.members'),
				icon: 'lucide:user-round-check',
				body: members
			}
		]}
	/>
{/if}

<Sheet
	open={adding}
	on_open_change={(open) => {
		if (!open) adding = false;
	}}
	title={t('cohorts.add_members')}
>
	{#if record && adding}
		<!-- the PICs of companies no active cohort holds -->
		<Table
			{ctx}
			of="contacts"
			key="cohort-candidates"
			where={{ company_id: { is: { cohort_memberships: { none: { active: { eq: true } } } } } }}
			order_by={{ full_name: 'asc' }}
			columns={['full_name', 'job_title', 'company_id', 'email']}
			toolbar={{
				title: false,
				new: false,
				actions: [
					{
						icon: 'lucide:user-round-plus',
						name: t('cohorts.add_members'),
						description: t('cohorts.add_members_hint'),
						requires_selection: true as const,
						run: (contacts: readonly Id<'contacts'>[]) =>
							ctx
								.act({
									'cohort_members.create': contacts.map((contact) => ({
										cohort: record.id,
										contact
									}))
								})
								.pipe(Effect.tap(() => Effect.sync(() => (adding = false))))
					}
				]
			}}
		/>
	{/if}
</Sheet>
