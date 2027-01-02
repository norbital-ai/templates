<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'field_ops_contractor', 'jobs'> } = $props();
	const t = ctx.t;
	const mode = $derived(
		ctx.match({
			controller: ['admin', 'field_ops_controller'],
			contractor: ['field_ops_contractor', 'field_ops_whatsapp']
		})
	);
</script>

<AppShell
	icon="lucide:hard-hat"
	title={t('app.field_ops_contractor.header_title')}
	description={t('app.field_ops_contractor.header_description')}
>
	{#if mode.kind === 'controller'}
		<Table
			ctx={mode.ctx}
			landmark="jobs"
			of="job_assignments"
			key="jobs"
			toolbar={{
				title: t('app.field_ops_contractor.dispatched_jobs'),
				description: t('app.field_ops_contractor.scope_workspace'),
				new: true
			}}
			order_by={{ dispatched_at: 'desc' }}
			columns={[
				{ field: 'title', label: t('component.job') },
				{ field: 'site_id', label: t('component.site') },
				{ field: 'scheduled_for', label: t('component.scheduled') },
				{ field: 'assignee_user_id', label: t('component.contractor') },
				{ field: 'open_findings', label: t('component.open_findings'), align: 'end' },
				{ field: 'status', label: t('component.status') }
			]}
		/>
	{:else}
		<Table
			ctx={mode.ctx}
			landmark="jobs"
			of="job_assignments"
			key="jobs"
			toolbar={{
				title: t('app.field_ops_contractor.dispatched_jobs'),
				description: t('app.field_ops_contractor.scope_own'),
				new: false
			}}
			order_by={{ dispatched_at: 'desc' }}
			columns={[
				{ field: 'title', label: t('component.job') },
				{ field: 'site_id', label: t('component.site') },
				{ field: 'scheduled_for', label: t('component.scheduled') },
				{ field: 'status', label: t('component.status') }
			]}
		/>
	{/if}
</AppShell>
