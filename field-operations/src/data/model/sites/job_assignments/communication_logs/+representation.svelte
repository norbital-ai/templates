<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { type RecordView, EmptyState, format, RecordShell } from '@norbital-ai/ui';
	import { senderName } from '../../../../../service/dispatch/+service.js';

	let {
		ctx,
		view
	}: {
		ctx: PageContext;
		view: RecordView<'communication_logs'>;
	} = $props();
	const record = $derived(view.mode !== 'create' ? view.record : null);
</script>

{#if record == null}
	<EmptyState title={ctx.t('component.communication_recorded_automatically')} />
{:else}
	<RecordShell
		{ctx}
		of="communication_logs"
		id={record.id}
		subtitle={record.sender_user_id != null
			? ['sender_user_id', 'sent_at']
			: `${senderName(record.sender, []) ?? '—'} · ${format({ kind: 'instant' }, record.sent_at, {
					locale: ctx.locale,
					zone: ctx.tz
				})}`}
		fields={['sent_at', 'job_assignment_id', 'sender_user_id', 'message']}
		sections={[
			{
				name: 'message',
				icon: 'lucide:message-square',
				title: ctx.t('section.message'),
				fields: ['sent_at', 'job_assignment_id', 'sender_user_id', 'message']
			}
		]}
	/>
{/if}
