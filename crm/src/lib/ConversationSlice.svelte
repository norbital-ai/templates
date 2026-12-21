<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Button, ReadonlyMarkdown, Sheet, format, open_record } from '@norbital-ai/ui';
	import { Inline } from '@norbital-ai/ui/layout';
	import type { Id } from '@norbital-ai/fuselage';
	import type { TimelineItem } from './activity-timeline.js';
	let { ctx, messages }: { ctx: PageContext; messages: readonly TimelineItem[] } = $props();
	let visible = $state(20);
	/** The message whose job is being reassigned through `activities_file` (filed manually, kept by the classifier). */
	let reassigning = $state<Id<'activities'> | null>(null);
	const t = ctx.t;
	const visibleMessages = $derived(messages.slice(0, visible));
	const visibleIds = $derived(visibleMessages.map((message) => message.id));
	const details = $derived(
		visibleIds.length === 0
			? null
			: ctx.query({
					activities: {
						where: { id: { in: visibleIds } },
						fields: ['detail', 'company', 'contact_id', 'project_id'],
						limit: visibleIds.length
					}
				})
	);
	const byId = $derived(
		new Map((details?.current?.activities.rows ?? []).map((row) => [row.id, row]))
	);
	const reassigned = $derived(reassigning === null ? undefined : byId.get(reassigning));
</script>

<ol class="conversation">
	{#each visibleMessages as message (message.id)}
		<li>
			<Inline align="center" gap="sm">
				<span>{message.handle ?? message.subject}</span>
				{#if message.direction}<span>
						{t(message.direction === 'outbound' ? 'timeline.outgoing' : 'timeline.incoming')}
					</span>{/if}
				<time datetime={message.occurred_at}>
					{format({ kind: 'instant' }, message.occurred_at, { locale: ctx.locale })}
				</time>
				<Button variant="ghost" onclick={() => open_record('activities', message.id)}>
					{t('timeline.message_details')}
				</Button>
				<Button
					variant="ghost"
					onclick={() => {
						reassigning = message.id;
					}}
				>
					{t('timeline.reassign')}
				</Button>
			</Inline>
			{#if details?.error !== undefined}
				<p role="alert">{t('timeline.message_failed')}</p>
			{:else if details?.current === undefined}
				<p>{t('timeline.loading')}</p>
			{:else}
				{@const record = byId.get(message.id)}
				<ReadonlyMarkdown value={record?.detail ?? ''} />
			{/if}
		</li>
	{/each}
</ol>
{#if visible < messages.length}<Button variant="outline" onclick={() => (visible += 20)}>
		{t('timeline.more_messages')}
	</Button>{/if}

{#if reassigning !== null && reassigned !== undefined}
	{@const activity = reassigning}
	{#await import('./FileActivitySheet.svelte') then { default: FileActivitySheet }}
		<FileActivitySheet
			{ctx}
			title={t('timeline.reassign')}
			activities={[activity]}
			filed={reassigned}
			on_close={() => (reassigning = null)}
		/>
	{:catch}
		<Sheet
			open
			on_open_change={(open) => !open && (reassigning = null)}
			title={t('timeline.reassign')}
		>
			<Alert.Root variant="destructive">
				<Alert.Title>{t('crm.sheet_failed')}</Alert.Title>
			</Alert.Root>
		</Sheet>
	{/await}
{/if}

<style>
	.conversation {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	li {
		padding: 12px 0;
		border-top: 1px solid var(--color-border);
	}
</style>
