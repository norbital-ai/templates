<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table, Tabs } from '@norbital-ai/ui';
	import { Effect, Schema } from 'effect';
	import { needsAttention, refile } from '../../service/message_intake/+service.js';

	let { ctx }: { ctx: AppPageContext<'operations', 'projects'> } = $props();
	const updateMessagesCtx = $derived(ctx.with({ update: ['project_messages'] }));
	const attention = ctx.query.project_messages({
		name: 'default',
		where: needsAttention,
		aggregate: { count: true }
	});
	const attentionCount = $derived(attention.current?.count ?? 0);

	class NothingToRetry extends Schema.TaggedError<NothingToRetry>()('NothingToRetry', {
		message: Schema.String
	}) {}
	const retrySelected = (
		editCtx: NonNullable<typeof updateMessagesCtx>,
		ids: readonly Id<'project_messages'>[]
	) =>
		Effect.gen(function* () {
			const messages = yield* editCtx.query.project_messages({
				name: 'filing',
				where: { id: { in: [...ids] } },
				limit: ids.length
			});
			const updates = messages.rows.flatMap((target) => {
				const set = refile(target);
				return set === null ? [] : [{ target, set }];
			});
			if (updates.length === 0)
				return yield* new NothingToRetry({ message: editCtx.t('messages.retry_none') });
			return yield* editCtx.update.project_messages(updates);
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
			actions: updateMessagesCtx
				? [
						{
							icon: 'lucide:refresh-cw',
							name: ctx.t('messages.retry_selected'),
							description: ctx.t('messages.retry_selected_desc'),
							requires_selection: true,
							run: (ids) => retrySelected(updateMessagesCtx, ids)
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
	variant="full"
>
	<Tabs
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
