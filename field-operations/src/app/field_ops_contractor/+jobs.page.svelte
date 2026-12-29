<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';
	import { isController } from '../../service/dispatch/+service.js';

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const dispatcher = $derived(isController(ctx));
</script>

<AppShell
	icon="lucide:hard-hat"
	title={t('app.field_ops_contractor.header_title')}
	description={t('app.field_ops_contractor.header_description')}
>
	<Table
		{ctx}
		landmark="jobs"
		of="job_assignments"
		key="jobs"
		toolbar={{
			title: t('app.field_ops_contractor.dispatched_jobs'),
			description: dispatcher
				? t('app.field_ops_contractor.scope_workspace')
				: t('app.field_ops_contractor.scope_own'),
			new: dispatcher
		}}
		order_by={{ dispatched_at: 'desc' }}
		columns={[
			{ field: 'title', label: t('component.job') },
			{ field: 'site_id', label: t('component.site') },
			{ field: 'scheduled_for', label: t('component.scheduled') },
			...(dispatcher
				? [
						{ field: 'assignee_user_id', label: t('component.contractor') } as const,
						{
							field: 'open_findings',
							label: t('component.open_findings'),
							align: 'end'
						} as const
					]
				: []),
			{ field: 'status', label: t('component.status') }
		]}
	/>
</AppShell>
