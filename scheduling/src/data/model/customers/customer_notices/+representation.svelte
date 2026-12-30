<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { type RecordOf, type RecordSection, format, RecordShell } from '@norbital-ai/ui';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'customer_notices'>;
		ctx: ModelPageContext<'customer_notices'>;
	} = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const createCtx = $derived(ctx.with({ create: ['customer_notices'] }));
	const role = $derived(
		ctx.match({
			full: ['admin', 'operations', '$approval'],
			customer: ['customer']
		})
	);

	const scopedCustomer = $derived(view.mode !== 'create' || view.values.customer != null);
	const scopedAppointment = $derived(view.mode !== 'create' || view.values.appointment != null);

	const noticeFields = $derived<readonly ('subject' | 'customer' | 'appointment' | 'body')[]>([
		'subject',
		...(scopedCustomer ? ([] as const) : (['customer'] as const)),
		...(scopedAppointment ? ([] as const) : (['appointment'] as const)),
		'body'
	]);

	const deliveryFields = [
		'whatsapp_message',
		'whatsapp_error',
		'to_address',
		'delivery',
		'delivery_reason',
		'sent_at',
		'delivered_at',
		'delivery_presumed',
		'opened_at',
		'replied_at',
		'reply_excerpt',
		'auto_replied_at'
	] as const;

	const storedFields = $derived([...noticeFields, ...deliveryFields]);

	const noticeSection = $derived<RecordSection<RecordOf<'customer_notices'>>>({
		name: 'notice',
		icon: 'lucide:file-text',
		title: t('models.customer_notices.singular'),
		fields: [...noticeFields]
	});

	const deliverySection = $derived<RecordSection<RecordOf<'customer_notices'>>>({
		name: 'delivery',
		icon: 'lucide:send',
		title: t('section.delivery'),
		fields: [...deliveryFields],
		default_open: false,
		summary: (r: RecordOf<'customer_notices'>) =>
			r.sent_at == null
				? t('summary.not_sent')
				: t('summary.sent', {
						at: format({ kind: 'instant' }, r.sent_at, {
							locale: ctx.locale,
							zone: ctx.tz
						})
					})
	});
</script>

{#if view.mode === 'create'}
	{#if createCtx}
		<RecordShell
			ctx={createCtx}
			of="customer_notices"
			fields={noticeFields}
			mode="create"
			values={view.values}
			sections={[noticeSection]}
		/>
	{/if}
{:else if role.kind === 'full'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		<RecordShell
			ctx={role.ctx}
			of="customer_notices"
			id={narrowed.record.id}
			title={narrowed.record.subject}
			fields={storedFields}
			sections={[noticeSection, deliverySection]}
		/>
	{/if}
{:else}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		<RecordShell
			ctx={role.ctx}
			of="customer_notices"
			id={narrowed.record.id}
			title={narrowed.record.subject}
			fields={noticeFields}
			sections={[noticeSection]}
		/>
	{/if}
{/if}
