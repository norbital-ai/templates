<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { RecordShell, type RecordSection } from '@norbital-ai/ui';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'provider_time_off'>;
		ctx: ModelPageContext<'provider_time_off'>;
	} = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const createCtx = $derived(ctx.with({ create: ['provider_time_off'] }));
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const scopedProvider = $derived(
		record !== null || (view.mode === 'create' && view.values.provider != null)
	);

	const fields = $derived(
		scopedProvider ? (['period', 'reason'] as const) : (['provider', 'period', 'reason'] as const)
	);

	const sections = $derived<RecordSection[]>([
		{
			name: 'time_off',
			icon: 'lucide:calendar-off',
			title: t('models.provider_time_off.singular'),
			fields: [...fields]
		}
	]);
</script>

{#if view.mode === 'create'}
	{#if createCtx}
		<RecordShell
			ctx={createCtx}
			of="provider_time_off"
			fields={[...fields]}
			mode="create"
			values={view.values}
			{sections}
		/>
	{/if}
{:else}
	<RecordShell {ctx} of="provider_time_off" fields={[...fields]} id={view.record.id} {sections} />
{/if}
