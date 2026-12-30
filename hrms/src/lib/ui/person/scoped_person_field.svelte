<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Field, Picker, use_form, type FieldEditor } from '@norbital-ai/ui';
	import { idOf } from '../../../service/reads/io.js';

	/** An employment or a person picked within the form's current (or fixed) company. */
	let {
		ctx,
		name = 'employment_id',
		entityId
	}: {
		ctx: PageContext<
			| 'requester'
			| 'manager'
			| 'entity_hr_controller'
			| 'hr_controller'
			| 'hr_manager'
			| '$approval'
		>;
		name?: 'employment_id' | 'employee_id';
		entityId: Id<'entity'> | null;
	} = $props();
	const form = use_form();
	const entity = $derived.by(() => {
		const raw = form?.get('entity_id');
		return typeof raw === 'string' ? idOf('entity', raw) : entityId;
	});
	const scope = $derived(entity === null ? null : { entity_id: { eq: entity } });
</script>

{#snippet editor(field: FieldEditor)}
	{@const picker = {
		ctx,
		id: field.id,
		value: typeof field.value === 'string' ? field.value : null,
		disabled: field.disabled,
		invalid: field.error !== undefined,
		on_change: field.on_change
	}}
	{#if name === 'employment_id'}
		<Picker {...picker} of="employment" {...scope === null ? {} : { where: scope }} />
	{:else}
		<Picker
			{...picker}
			of="employee_profile"
			{...scope === null ? {} : { where: { employment: { some: scope } } }}
		/>
	{/if}
{/snippet}

<Field {ctx} {name} {editor} />
