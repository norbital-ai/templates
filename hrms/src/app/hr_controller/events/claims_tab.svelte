<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { open_record, Table } from '@norbital-ai/ui';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import PaidBadge from '../../../lib/ui/payroll/paid_badge.svelte';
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

	const clock = ctx.clock('day');
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

{#snippet paidCell({ value }: { value: unknown })}<PaidBadge paid={value != null} {ctx} />{/snippet}

<Table
	landmark="list"
	{ctx}
	of="claim_catalog_entry"
	key="claim_catalog_entry"
	where={{ entity_id: { eq: companyId } }}
	order_by={{ incurred_on: 'desc' }}
	toolbar={{
		new: canManageHr(ctx)
			? () =>
					open_record('claim_catalog_entry', 'new', {
						values: { entity_id: companyId, incurred_on: clock.today }
					})
			: false,
		title: ctx.t('app.claims.title'),
		description: ctx.t('app.claims.description'),
		context: { entity_id: companyId }
	}}
	columns={[
		{ field: 'employment_id', cell: who },
		{ field: 'catalog_code', kind: CODE_KIND },
		'quantity',
		'incurred_on',
		{ field: 'payroll_run_id', cell: paidCell }
	]}
/>
