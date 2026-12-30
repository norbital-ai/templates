<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import {
		Field,
		type FieldEditor,
		Picker,
		RecordForm,
		Section,
		toast,
		use_record_controller
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Effect } from 'effect';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'adhoc_costs'>; ctx: ModelPageContext<'adhoc_costs'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const hideProject = $derived(
		record !== null || (view.mode === 'create' && view.values.project_id != null)
	);

	function handleCatalogPick(
		nextId: Id<'item_matrix'> | null,
		onFieldChange: (v: string | null) => void
	): void {
		onFieldChange(nextId);
		const form = liveForm;
		const picked = nextId;
		if (!picked || !form) return;
		fork(
			Effect.gen(function* () {
				const cat = (yield* ctx.query.item_matrix({
					name: 'price_list',
					as_of: 'approved',
					where: { id: { eq: picked } },
					limit: 1
				})).rows[0];
				if (!cat) return;
				if (!form.get('title')) form.set('title', cat.name);
				const currentRate = form.get('unit_rate');
				if (
					currentRate == null ||
					currentRate === '' ||
					currentRate === '0' ||
					currentRate === '0.00' ||
					currentRate === 0
				) {
					form.set('unit_rate', cat.unit_rate);
				}
			}),
			(error) => toast.error(error.message)
		);
	}
</script>

{#snippet catalogEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="item_matrix"
		as_of="approved"
		id={field.id}
		where={{ active: { eq: true }, category: { eq: 'additional_cost' } }}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => handleCatalogPick(next, field.on_change)}
	/>
{/snippet}

<RecordForm {ctx} {view} subtitle={['catalog_item_id', 'status', 'currency']}>
	<Section icon="lucide:receipt-text" first name="adhoc" title={t('section.adhoc_cost')}>
		<Grid minimum="compact">
			<Field {ctx} name="catalog_item_id" editor={catalogEditor} />
			<Field {ctx} name="title" />
			{#if !hideProject}
				<Field {ctx} name="project_id" />
			{/if}
			{#if record !== null}
				<Field {ctx} name="status" />
			{/if}
			<Field {ctx} name="contact_id" />
			<Field {ctx} name="incurred_date" />
			{#if record !== null}
				<Field {ctx} name="currency" readonly />
				<Field {ctx} name="unit" readonly />
			{/if}
			<Field {ctx} name="qty" />
			<Field {ctx} name="unit_rate" />
			{#if record !== null}
				<Field {ctx} name="amount" readonly />
			{/if}
			<Column span="all"><Field {ctx} name="notes" /></Column>
			<Column span="all"><Field {ctx} name="attachments" /></Column>
		</Grid>
	</Section>
</RecordForm>
