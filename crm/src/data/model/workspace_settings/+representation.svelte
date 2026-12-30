<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import type { RecordSection } from '@norbital-ai/ui';
	import { RecordShell } from '@norbital-ai/ui';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'workspace_settings'>;
		ctx: ModelPageContext<'workspace_settings'>;
	} = $props();
	const t = ctx.t;
	const fields = [
		'seller_name',
		'offering_summary',
		'research_focus',
		'projects_prompt',
		'email_guidance',
		'sender_name',
		'apollo_projects_variable'
	] as const;
	const sections: RecordSection[] = [
		{
			name: 'seller',
			icon: 'lucide:sparkles',
			title: t('settings.seller_section'),
			fields: ['seller_name', 'offering_summary', 'research_focus']
		},
		{
			name: 'outreach',
			icon: 'lucide:send',
			title: t('settings.outreach_section'),
			fields: ['projects_prompt', 'email_guidance', 'sender_name', 'apollo_projects_variable']
		}
	];
</script>

{#if view.mode === 'create'}
	<RecordShell
		{ctx}
		of="workspace_settings"
		mode="create"
		values={view.values}
		{fields}
		{sections}
	/>
{:else}
	<RecordShell {ctx} of="workspace_settings" id={view.record.id} {fields} {sections} />
{/if}
