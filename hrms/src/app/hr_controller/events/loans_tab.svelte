<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { open_record, Table } from '@norbital-ai/ui';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import type { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';

	let {
		ctx,
		stints,
		companyId
	}: {
		ctx: PageContext;
		stints: ReturnType<typeof stintNames>;
		companyId: Id<'entity'>;
	} = $props();
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

<Table
	landmark="list"
	{ctx}
	of="loan_catalog_entry"
	key="loans"
	where={{ entity_id: { eq: companyId } }}
	order_by={{ created_at: 'desc' }}
	toolbar={{
		new: canManageHr(ctx)
			? () => open_record('loan_catalog_entry', 'new', { values: { entity_id: companyId } })
			: false,
		title: ctx.t('app.loans.title'),
		description: ctx.t('v2.loans_help'),
		context: { entity_id: companyId }
	}}
	columns={[
		{ field: 'employment_id', cell: who },
		{ field: 'catalog_code', kind: CODE_KIND },
		'quantity',
		'repayment_period'
	]}
/>
