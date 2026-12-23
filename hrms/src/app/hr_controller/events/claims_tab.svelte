<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { open_record, Table } from '@norbital-ai/ui';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import PaidBadge from '../../../lib/ui/payroll/paid_badge.svelte';
	import type { CompanyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import type { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';
	import type { pageLaws } from '../../../lib/ui/law.svelte.js';
	import { numberOf } from '../../../lib/foundation.js';
	import { parseClaimSheet } from '../../../data/model/entry/service/entry_workbook.js';
	import {
		employmentQuery,
		entryImport,
		plain,
		windowOf
	} from '../../../lib/ui/workbook/entry_import.svelte.js';

	let {
		ctx,
		scope,
		stints,
		laws,
		companyId
	}: {
		ctx: PageContext;
		scope: CompanyScope;
		stints: ReturnType<typeof stintNames>;
		laws: ReturnType<typeof pageLaws>;
		companyId: Id<'entity'>;
	} = $props();

	const clock = ctx.clock('day');

	const importClaims = entryImport(ctx, scope, laws, {
		action: 'claim_catalog_entry.create',
		label: () => ctx.t('app.claims.title'),
		load: (id) => ctx.query({ employment: employmentQuery(id) }),
		held: (window) =>
			ctx.query({
				claim_catalog_entry: {
					where: {
						employment_id: { in: window.stints },
						incurred_on: { gte: window.from, lte: window.to }
					},
					fields: ['employment_id', 'catalog_code', 'quantity', 'incurred_on'],
					limit: 10000
				}
			}),
		build: (grids, party, held) => {
			const parsed = parseClaimSheet(grids, {
				...party,
				existing: (held?.claim_catalog_entry.rows ?? []).map((row) => ({
					...row,
					quantity: numberOf(row.quantity) ?? 0,
					description: null
				}))
			});
			return {
				warnings: parsed.warnings,
				window: windowOf(
					parsed.rows.map((row) => ({ employment_id: row.employment_id, days: [row.incurred_on] }))
				),
				rows: parsed.rows.map((row) => ({
					entity_id: row.entity_id,
					employment_id: row.employment_id,
					catalog_code: row.catalog_code,
					quantity: plain(row.quantity),
					incurred_on: PlainDate.unsafe(row.incurred_on)
				}))
			};
		}
	});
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
		actions: !canManageHr(ctx) ? [] : [importClaims(ctx.t('import.claims'))]
	}}
	columns={[
		{ field: 'employment_id', cell: who },
		{ field: 'catalog_code', kind: CODE_KIND },
		'quantity',
		'incurred_on',
		{ field: 'payroll_run_id', cell: paidCell }
	]}
/>
