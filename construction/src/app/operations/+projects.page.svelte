<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table, Tabs } from '@norbital-ai/ui';
	import { Effect, Schema } from 'effect';
	import { needsAttention, refile } from '../../data/model/project_messages/attention.js';

	let { ctx }: { ctx: PageContext } = $props();
	const attention = ctx.query({
		project_messages: { where: needsAttention, aggregate: { count: true } }
	});
	const attentionCount = $derived(attention.current?.project_messages.count ?? 0);

	class NothingToRetry extends Schema.TaggedError<NothingToRetry>()('NothingToRetry', {
		message: Schema.String
	}) {}
	const retrySelected = (ids: readonly Id<'project_messages'>[]) =>
		Effect.gen(function* () {
			const { project_messages: messages } = yield* ctx.query({
				project_messages: {
					where: { id: { in: [...ids] } },
					fields: ['revision', 'project_id', 'transcription', 'recording'],
					limit: ids.length
				}
			});
			const updates = messages.rows.flatMap((target) => {
				const set = refile(target);
				return set === null ? [] : [{ target, set }];
			});
			if (updates.length === 0)
				return yield* new NothingToRetry({ message: ctx.t('messages.retry_none') });
			return yield* ctx.act({ 'project_messages.update': updates });
		});
</script>

{#snippet projects()}
	<Table
		{ctx}
		of="projects"
		landmark="projects"
		page_size={50}
		toolbar={{ title: false }}
		columns={[
			'project_name',
			'project_number',
			'project_role',
			'client_id',
			'status',
			'schedule_range',
			'open_task_count',
			'active_contract_count'
		]}
	/>
{/snippet}

{#snippet attentionMessages()}
	<Table
		{ctx}
		of="project_messages"
		key="messages-needing-attention"
		where={needsAttention}
		order_by={{ occurred_at: 'desc' }}
		toolbar={{
			title: false,
			description: ctx.t('messages.attention_description'),
			actions: ctx.catalog?.project_messages?.update
				? [
						{
							icon: 'lucide:refresh-cw',
							name: ctx.t('messages.retry_selected'),
							description: ctx.t('messages.retry_selected_desc'),
							requires_selection: true,
							run: retrySelected
						}
					]
				: [],
			new: false
		}}
		columns={[
			'occurred_at',
			'sender_name',
			'subject',
			'project_id',
			'transcription',
			'extraction_status',
			'reason'
		]}
	/>
{/snippet}

<AppShell
	icon="lucide:building-2"
	title={ctx.t('app.operations.page_projects')}
	description={ctx.t('app.operations.projects_description')}
	banner="app-media/construction_project_workspace-banner.webp"
	variant="full"
>
	<Tabs
		level={2}
		tabs={[
			{ name: 'projects', title: ctx.t('app.operations.page_projects'), body: projects },
			{
				name: 'attention',
				title: ctx.t('messages.attention_title'),
				...(attentionCount > 0 ? { count: attentionCount } : {}),
				body: attentionMessages
			}
		]}
	/>
</AppShell>
