<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { RecordShell, type RecordOf, type RecordSection } from '@norbital-ai/ui';

	let { view, ctx }: { view: ModelRecordView<'services'>; ctx: ModelPageContext<'services'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const createCtx = $derived(ctx.with({ create: ['services'] }));
	const role = $derived(
		ctx.match({
			full: ['admin', 'operations', '$approval'],
			customer: ['customer'],
			portal: ['portal_visitor'],
			provider: ['provider']
		})
	);

	const fullSections = $derived<RecordSection<RecordOf<'services'>>[]>([
		{
			name: 'service',
			icon: 'lucide:briefcase',
			title: t('models.services.singular'),
			fields: ['name', 'category', 'skill', 'active', 'description']
		},
		{
			name: 'pricing',
			icon: 'lucide:clock',
			title: t('section.pricing_duration'),
			fields: ['duration_minutes', 'price']
		}
	]);
</script>

{#if view.mode === 'create'}
	{#if createCtx}
		<RecordShell
			ctx={createCtx}
			of="services"
			mode="create"
			values={view.values}
			sections={fullSections}
		/>
	{/if}
{:else if role.kind === 'full'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		<RecordShell
			ctx={role.ctx}
			of="services"
			id={narrowed.record.id}
			title={narrowed.record.name}
			sections={fullSections}
		/>
	{/if}
{:else if role.kind === 'customer'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		<RecordShell
			ctx={role.ctx}
			of="services"
			id={narrowed.record.id}
			title={narrowed.record.name}
			fields={['name', 'category', 'skill', 'description', 'duration_minutes', 'price']}
			sections={[
				{
					name: 'service',
					icon: 'lucide:briefcase',
					title: t('models.services.singular'),
					fields: ['name', 'category', 'skill', 'description']
				},
				{
					name: 'pricing',
					icon: 'lucide:clock',
					title: t('section.pricing_duration'),
					fields: ['duration_minutes', 'price']
				}
			]}
		/>
	{/if}
{:else if role.kind === 'portal'}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		<RecordShell
			ctx={role.ctx}
			of="services"
			id={narrowed.record.id}
			title={narrowed.record.name}
			fields={['name', 'category', 'description', 'duration_minutes', 'price']}
			sections={[
				{
					name: 'service',
					icon: 'lucide:briefcase',
					title: t('models.services.singular'),
					fields: ['name', 'category', 'description']
				},
				{
					name: 'pricing',
					icon: 'lucide:clock',
					title: t('section.pricing_duration'),
					fields: ['duration_minutes', 'price']
				}
			]}
		/>
	{/if}
{:else}
	{@const narrowed = view.for(role.ctx)}
	{#if narrowed.mode !== 'create'}
		<RecordShell
			ctx={role.ctx}
			of="services"
			id={narrowed.record.id}
			title={narrowed.record.name}
			fields={['name', 'category', 'description', 'duration_minutes']}
			sections={[
				{
					name: 'service',
					icon: 'lucide:briefcase',
					title: t('models.services.singular'),
					fields: ['name', 'category', 'description']
				},
				{
					name: 'pricing',
					icon: 'lucide:clock',
					title: t('section.pricing_duration'),
					fields: ['duration_minutes']
				}
			]}
		/>
	{/if}
{/if}
