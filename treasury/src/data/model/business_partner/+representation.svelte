<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { RecordShell, type RecordSection } from '@norbital-ai/ui';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'business_partner'>; ctx: ModelPageContext<'business_partner'> } =
		$props();
	const t = ctx.t;

	const sections: readonly RecordSection[] = [
		{
			name: 'partner',
			icon: 'lucide:contact-round',
			title: t('app.sections.partner'),
			fields: ['name', 'role', 'country', 'aliases']
		},
		{
			name: 'terms',
			icon: 'lucide:file-check-2',
			title: t('app.sections.terms'),
			fields: ['payment_terms', 'products', 'eligible_banks', 'notes']
		}
	];
</script>

{#if view.mode === 'create'}
	<RecordShell {ctx} of="business_partner" mode="create" values={view.values} {sections} />
{:else}
	<RecordShell {ctx} of="business_partner" id={view.record.id} {sections} />
{/if}
