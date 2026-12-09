<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import {
		Field,
		type FieldEditor,
		Picker,
		RecordForm,
		type RecordView,
		Section,
		toast,
		use_record_controller
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Effect } from 'effect';

	let { view, ctx }: { view: RecordView<'adhoc_costs'>; ctx: PageContext } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const hideProject = $derived(
		record !== null || (view.mode === 'create' && view.values.project_id != null)
	);

	/** Fills the cost from the one picked catalogue item, read as it is picked (the picker searches the catalogue). */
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
				const cat = (yield* ctx.query({
					item_matrix: {
						where: { id: { eq: picked } },
						fields: ['name', 'unit', 'currency', 'unit_rate'],
						limit: 1
					}
				})).item_matrix.rows[0];
				if (!cat) return;
				if (!form.get('title')) form.set('title', cat.name);
				form.set('unit', cat.unit);
				form.set('currency', cat.currency);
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
			<Field {ctx} name="currency" readonly />
			<Field {ctx} name="unit" readonly />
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
