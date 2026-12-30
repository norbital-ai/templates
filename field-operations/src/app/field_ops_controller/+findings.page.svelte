<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'field_ops_controller', 'findings'> } = $props();
	const t = ctx.t;
</script>

<AppShell
	icon="lucide:shield-alert"
	title={t('app.field_ops_controller.tab_findings')}
	description={t('app.field_ops_controller.findings_description')}
>
	<Table
		{ctx}
		landmark="findings"
		of="suspicious_activity_logs"
		key="findings"
		initial_filter={{ status: { eq: 'open' } }}
		order_by={{ created_at: 'desc' }}
		toolbar={{
			title: t('app.field_ops_controller.tab_findings'),
			new: true
		}}
		columns={[
			'status',
			{ field: 'job_assignment_id', label: t('component.job') },
			{ field: 'reason', label: t('component.suspicion_judgement') },
			'origin',
			'resolved_by',
			'resolved_at'
		]}
	/>
</AppShell>
