<script lang="ts">
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { RecordShell, Sheet, Table } from '@norbital-ai/ui';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import SealedBadge from '../../../lib/ui/payroll/sealed_badge.svelte';
	import type { CompanyScope } from '../../../lib/ui/scopes/company_scope.svelte.js';
	import type { stintNames } from '../../../lib/ui/person/stint_names.svelte.js';
	import type { pageLaws } from '../../../lib/ui/law.svelte.js';
	import { numberOf } from '../../../lib/foundation.js';
	import {
		parseLoanSheet,
		parseRepaymentSheet
	} from '../../../data/model/entry/service/entry_workbook.js';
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
	let creating = $state(false);

	const importLoans = entryImport(ctx, scope, laws, {
		action: 'loan_catalog_entry.create',
		label: () => ctx.t('app.loans.title'),
		load: (id) => ctx.query({ employment: employmentQuery(id) }),
		held: (window) =>
			ctx.query({
				loan_catalog_entry: {
					where: {
						employment_id: { in: window.stints },
						repayment_period: { overlaps: { from: window.from, to: window.to } }
					},
					fields: ['employment_id', 'catalog_code', 'quantity', 'repayment_period'],
					limit: 10000
				}
			}),
		build: (grids, party, held) => {
			const parsed = parseLoanSheet(grids, {
				...party,
				existing: (held?.loan_catalog_entry.rows ?? []).map((row) => ({
					employment_id: row.employment_id,
					catalog_code: row.catalog_code,
					quantity: numberOf(row.quantity) ?? 0,
					from: row.repayment_period.from,
					to: row.repayment_period.to
				}))
			});
			return {
				warnings: parsed.warnings,
				window: windowOf(
					parsed.rows.map((row) => ({
						employment_id: row.employment_id,
						days: [row.repayment_from, row.repayment_to]
					}))
				),
				rows: parsed.rows.map((row) => ({
					entity_id: row.entity_id,
					employment_id: row.employment_id,
					catalog_code: row.catalog_code,
					quantity: plain(row.quantity),
					repayment_period: {
						from: PlainDate.unsafe(row.repayment_from),
						to: row.repayment_to == null ? null : PlainDate.unsafe(row.repayment_to)
					}
				}))
			};
		}
	});

	const importRepayments = entryImport(ctx, scope, laws, {
		action: 'loan_catalog_entry_repayment.create',
		label: () => ctx.t('v2.repayments'),
		// a repayment names its loan: the company's loans are what the sheet parses against
		load: (id) =>
			ctx.query({
				employment: employmentQuery(id),
				loan_catalog_entry: {
					where: { entity_id: { eq: id } },
					fields: ['employment_id', 'catalog_code'],
					limit: 10000
				}
			}),
		held: (window) =>
			ctx.query({
				loan_catalog_entry_repayment: {
					where: {
						employment_id: { in: window.stints },
						paid_on: { gte: window.from, lte: window.to }
					},
					fields: ['employment_id', 'loan_id', 'amount', 'paid_on'],
					limit: 10000
				}
			}),
		build: (grids, party, held, current) => {
			const parsed = parseRepaymentSheet(grids, {
				...party,
				loans: current.loan_catalog_entry.rows.map((row) => ({
					id: row.id,
					employment_id: row.employment_id,
					catalog_code: row.catalog_code
				})),
				existing: (held?.loan_catalog_entry_repayment.rows ?? []).map((row) => ({
					employment_id: row.employment_id,
					loan_id: row.loan_id,
					amount: numberOf(row.amount) ?? 0,
					paid_on: row.paid_on == null ? null : String(row.paid_on)
				}))
			});
			return {
				warnings: parsed.warnings,
				window: windowOf(
					parsed.rows.map((row) => ({ employment_id: row.employment_id, days: [row.paid_on] }))
				),
				rows: parsed.rows.map((row) => ({
					entity_id: row.entity_id,
					employment_id: row.employment_id,
					loan_id: row.loan_id,
					amount: plain(row.amount),
					paid_on: PlainDate.unsafe(row.paid_on)
				}))
			};
		}
	});
</script>

{#snippet who({ value }: { value: unknown })}{stints.of(value)}{/snippet}

{#snippet sealCell({ value }: { value: unknown })}<SealedBadge
		sealed={value != null}
		{ctx}
	/>{/snippet}

<Table
	landmark="list"
	{ctx}
	of="loan_catalog_entry"
	key="loans"
	where={{ entity_id: { eq: companyId } }}
	order_by={{ created_at: 'desc' }}
	toolbar={{
		new: canManageHr(ctx) ? () => (creating = true) : false,
		title: ctx.t('app.loans.title'),
		description: ctx.t('v2.loans_help'),
		actions: !canManageHr(ctx)
			? []
			: [importLoans(ctx.t('import.loans')), importRepayments(ctx.t('v2.import_repayments'))]
	}}
	columns={[
		{ field: 'employment_id', cell: who },
		{ field: 'catalog_code', kind: CODE_KIND },
		'quantity',
		'repayment_period',
		{ field: 'payroll_run_id', cell: sealCell }
	]}
/>
{#if creating}
	<Sheet
		open
		on_open_change={(open) => !open && (creating = false)}
		title={ctx.t('app.loans.title')}
	>
		<RecordShell
			{ctx}
			of="loan_catalog_entry"
			mode="create"
			values={{ entity_id: companyId }}
			on_done={() => (creating = false)}
		/>
	</Sheet>
{/if}
