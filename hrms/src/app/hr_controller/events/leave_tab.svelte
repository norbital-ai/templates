<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { open_record, Table } from '@norbital-ai/ui';
	import {
		LEAVE_APART,
		LEAVE_SPAN,
		leaveDates,
		leaveDatesOf
	} from '../../../lib/ui/leave_dates.js';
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

	const apart = $derived(
		ctx.query({
			leave_catalog_entry: {
				where: { entity_id: { eq: companyId }, ...LEAVE_APART },
				...LEAVE_SPAN
			}
		})
	);
	const datesApart = $derived(
		apart.current === undefined ? null : leaveDatesOf(ctx, apart.current.leave_catalog_entry.rows)
	);
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

{#snippet dates({
	row,
	value
}: {
	row: { readonly id: string };
	value: readonly { readonly [field: string]: unknown }[] | undefined;
})}{#if datesApart !== null}{datesApart.get(row.id) ?? leaveDates(ctx, value ?? [])}{/if}{/snippet}

<Table
	landmark="list"
	{ctx}
	of="leave_catalog_entry"
	key="leave-requests"
	where={{ entity_id: { eq: companyId } }}
	order_by={{ created_at: 'desc' }}
	toolbar={{
		new: canManageHr(ctx)
			? () => open_record('leave_catalog_entry', 'new', { values: { entity_id: companyId } })
			: false,
		title: ctx.t('v2.leave_requests'),
		description: ctx.t('v2.leave_help'),
		context: { entity_id: companyId }
	}}
	columns={[
		{ field: 'employment_id', cell: who },
		{ field: 'catalog_code', kind: CODE_KIND },
		{ field: 'leave_catalog_entry_day', label: ctx.t('leave.dates'), cell: dates }
	]}
/>
