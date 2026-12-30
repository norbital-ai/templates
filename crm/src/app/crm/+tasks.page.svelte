<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Alert, Sheet, Table, Tabs } from '@norbital-ai/ui';
	let { ctx }: { ctx: AppPageContext<'crm', 'tasks'> } = $props();
	const t = ctx.t;

	/** The viewer's own captured messages, and those of the accounts the workspace shares (nobody's own). */
	const mine = $derived({
		kind: { eq: 'message' as const },
		or: [
			{ source_user: { is_null: true as const } },
			...(ctx.actor?.kind === 'member' ? [{ source_user: { eq: ctx.actor.id } }] : [])
		]
	});
	const waiting = $derived(
		ctx.query.activities({
			name: 'default',
			where: { ...mine, classification: { eq: 'review' } },
			aggregate: { count: true }
		})
	);
	const waitingCount = $derived(waiting.current?.count ?? 0);
	let filing = $state<readonly Id<'activities'>[]>([]);
</script>

{#snippet tasks()}
	<Table
		{ctx}
		of="tasks"
		landmark="tasks"
		initial_filter={{ status: { eq: 'open' } }}
		order_by={{ due_on: 'asc' }}
		columns={['subject', 'kind', 'company', 'project_id', 'owner', 'due_on', 'status']}
		toolbar={{ title: false }}
	/>
{/snippet}

{#snippet messages()}
	<Table
		{ctx}
		of="activities"
		key="messages"
		where={mine}
		initial_filter={{ classification: { eq: 'review' } }}
		order_by={{ occurred_at: 'desc' }}
		columns={['subject', 'transport', 'company', 'occurred_at', 'classification', 'reason']}
		toolbar={{
			title: false,
			new: false,
			actions: [
				{
					icon: 'lucide:folder-input',
					name: t('messages.file'),
					requires_selection: true as const,
					run: (ids: readonly Id<'activities'>[]) => {
						filing = ids;
					}
				}
			]
		}}
	/>
{/snippet}

<AppShell
	icon="lucide:list-checks"
	title={t('tasks.title')}
	description={t('tasks.description')}
	variant="full"
>
	<Tabs
		tabs={[
			{ name: 'tasks', title: t('tasks.title'), icon: 'lucide:list-checks', body: tasks },
			{
				name: 'messages',
				title: t('messages.title'),
				icon: 'lucide:message-square',
				body: messages,
				...(waitingCount === 0 ? {} : { count: waitingCount })
			}
		]}
	/>
</AppShell>

{#if filing.length > 0}
	{#await import('../../lib/FileActivitySheet.svelte') then { default: FileActivitySheet }}
		<FileActivitySheet
			{ctx}
			title={t('messages.file')}
			activities={filing}
			on_close={() => (filing = [])}
		/>
	{:catch}
		<Sheet open on_open_change={(open) => !open && (filing = [])} title={t('messages.file')}>
			<Alert.Root variant="destructive">
				<Alert.Title>{t('crm.sheet_failed')}</Alert.Title>
			</Alert.Root>
		</Sheet>
	{/await}
{/if}
