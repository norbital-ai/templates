<script lang="ts">
	/** A person's dependants, as a table. A row opens its own record. */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { open_record, Table } from '@norbital-ai/ui';

	let { ctx, person }: { ctx: PageContext; person: Id<'employee_profile'> } = $props();
</script>

<Table
	{ctx}
	of="dependant"
	key="person-family"
	where={{ employee_id: { eq: person } }}
	toolbar={{
		title: false,
		new: () => open_record('dependant', 'new', { values: { employee_id: person } })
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
