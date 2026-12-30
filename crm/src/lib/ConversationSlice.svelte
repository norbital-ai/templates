<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Button, ReadonlyMarkdown, Sheet, format } from '@norbital-ai/ui';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import type { Id } from '@norbital-ai/fuselage';
	import type { TimelineItem } from '../service/activity_timeline/+service.js';

	let {
		ctx,
		messages
	}: { ctx: PageContext<'crm' | 'sales' | '$approval'>; messages: readonly TimelineItem[] } =
		$props();
	const salesCtx = $derived(ctx.for('sales'));
	let visible = $state(20);
	let reassigning = $state<Id<'activities'> | null>(null);
	const t = ctx.t;
	const visibleMessages = $derived(messages.slice(0, visible));
	const visibleIds = $derived(visibleMessages.map((message) => message.id));
	const details = $derived(
		visibleIds.length === 0
			? null
			: ctx.query.activities({
					name: 'message',
					where: { id: { in: visibleIds } },
					limit: visibleIds.length,
					omit: ['source_message', 'attachments']
				})
	);
	const byId = $derived(new Map((details?.current?.rows ?? []).map((row) => [row.id, row])));
	const reassigned = $derived(reassigning === null ? undefined : byId.get(reassigning));
</script>

<Stack gap="sm" divided>
	{#each visibleMessages as message (message.id)}
		<Stack gap="xs">
			<Cluster align="center" gap="sm">
				<span class="text-sm font-medium">{message.handle ?? message.subject}</span>
				{#if message.direction}
					<span class="text-meta">
						{t(message.direction === 'outbound' ? 'timeline.outgoing' : 'timeline.incoming')}
					</span>
				{/if}
				<time class="text-meta tabular-nums" datetime={message.occurred_at}>
					{format({ kind: 'instant' }, message.occurred_at, { locale: ctx.locale })}
				</time>
				<Button variant="ghost" onclick={() => ctx.open('activities', message.id)}>
					{t('timeline.message_details')}
				</Button>
				{#if salesCtx !== null}
					<Button variant="ghost" onclick={() => (reassigning = message.id)}>
						{t('timeline.reassign')}
					</Button>
				{/if}
			</Cluster>
			{#if details?.error !== undefined}
				<p role="alert" class="text-sm text-destructive">{t('timeline.message_failed')}</p>
			{:else if details?.current === undefined}
				<p class="text-meta">{t('timeline.loading')}</p>
			{:else}
				{@const record = byId.get(message.id)}
				<ReadonlyMarkdown value={record?.detail ?? ''} />
			{/if}
		</Stack>
	{/each}
	{#if visible < messages.length}
		<Inline>
			<Button variant="outline" onclick={() => (visible += 20)}>
				{t('timeline.more_messages')}
			</Button>
		</Inline>
	{/if}
</Stack>

{#if reassigning !== null && reassigned !== undefined && salesCtx !== null}
	{@const activity = reassigning}
	{#await import('./FileActivitySheet.svelte') then { default: FileActivitySheet }}
		<FileActivitySheet
			ctx={salesCtx}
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
