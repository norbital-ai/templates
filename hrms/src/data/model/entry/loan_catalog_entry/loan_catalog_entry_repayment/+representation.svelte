<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Form, RecordShell, type RecordView } from '@norbital-ai/ui';
	import { entryCompany } from '../../../../../lib/ui/person/entry_company.svelte.js';
	import { paidPeriods } from '../../../../../lib/ui/payroll/paid_period.svelte.js';
	let { view, ctx }: { view: RecordView<'loan_catalog_entry_repayment'>; ctx: PageContext } =
		$props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const paid = paidPeriods(ctx);
	const company = entryCompany(ctx, () => record?.employment_id);
</script>

<RecordShell
	{ctx}
	of="loan_catalog_entry_repayment"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
>
	<Form
		{ctx}
		of="loan_catalog_entry_repayment"
		mode={view.mode}
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: { id: record.id, record }}
		fields={['amount', 'paid_on', 'payment_reference']}
		confirm={paid.confirm(['paid_on'], () => company.id)}
	/>
</RecordShell>
