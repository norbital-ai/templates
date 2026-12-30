<script lang="ts">
	/** A person's dependants, as a table. A row opens its own record. */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';

	let {
		ctx,
		person
	}: {
		ctx: PageContext<
			'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
		>;
		person: Id<'employee_profile'>;
	} = $props();
	const canCreate = $derived(ctx.with({ create: ['dependant'] }) !== null);
</script>

<Table
	{ctx}
	of="dependant"
	key="person-family"
	where={{ employee_id: { eq: person } }}
	toolbar={{
		title: false,
		new: canCreate ? () => ctx.open('dependant', 'new', { values: { employee_id: person } }) : false
	}}
	columns={[
		'name',
		'relation',
		'effective_range',
		'born_on',
		'expected_on',
		'has_income',
		'disabled'
	]}
/>
