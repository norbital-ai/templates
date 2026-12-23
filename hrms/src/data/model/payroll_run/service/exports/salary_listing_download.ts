import { Effect } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { inForce } from '../../../../../lib/dated.js';
import { everyRow, type AnyReader } from '../../../../../lib/reads.js';
import { jsonObject } from '../../../../../lib/foundation.js';
import { termsChange } from '../../../employee_profile/service/person.js';
import { sheetsOf, workbookOf } from './salary_listing_export.js';
import { downloadWorkbook } from './xlsx_sheet.js';

/**
 * Every selected run's listing, read for the whole selection in two waves: the runs with their payslips, each with its
 * stint as it stood at the period's end, then those people's stints, which say who has left.
 */
export const listingRead = Effect.fn('payroll.listingRead')(function* (
	read: AnyReader,
	ids: readonly Id<'payroll_run'>[]
) {
	const {
		payroll_run: runs,
		payslip: slips,
		jurisdiction: laws
	} = yield* everyRow(read, {
		payroll_run: {
			where: { id: { in: [...ids] } },
			fields: ['period', 'kind', 'entity_id', 'salary_coverage'],
			limit: 1000,
			entity_id: { fields: ['name', 'settings_code'] }
		},
		payslip: {
			where: { payroll_run_id: { in: [...ids] } },
			fields: [
				'payroll_run_id',
				'employee_id',
				'employment_id',
				'gross_earnings',
				'net_pay',
				'tax_withheld',
				'employee_statutory',
				'employer_cost',
				'breakdown'
			],
			limit: 100,
			employment_id: {
				fields: ['employee_number', 'employee_id', 'service_started_on'],
				employee_id: { fields: ['name', 'identity_number'] },
				terms: { fields: ['effective_from', 'clears', 'job_title', 'department'] }
			}
		},
		jurisdiction: { fields: ['code', 'currency'], limit: 1000 }
	});
	if (runs.length !== new Set(ids).size)
		return yield* Effect.fail(
			new Error(
				'Some selected payroll runs could not be read; the salary listing was not exported.'
			)
		);
	const { employment: stints } = yield* everyRow(read, {
		employment: {
			where: { employee_id: { in: [...new Set(slips.map((slip) => slip.employee_id))] } },
			fields: ['employee_id', 'effective_range'],
			limit: 1000
		}
	});
	const closes = new Map(runs.map((run) => [run.id, run.salary_coverage.to ?? '']));
	// a run is paid in the currency of its company's jurisdiction
	const currency = new Map(laws.map((row) => [row.code, row.currency]));
	return {
		runs: runs.map((run) => ({
			...run,
			currency: currency.get(run.entity_id?.settings_code ?? '')
		})),
		slips: slips.map((slip) => {
			const stint = slip.employment_id;
			if (stint == null) return { ...slip, employment_id: null };
			const agreed = inForce(
				stint.terms.map((row) => termsChange(jsonObject(row))),
				closes.get(slip.payroll_run_id) ?? ''
			).state;
			return {
				...slip,
				employment_id: {
					employee_number: stint.employee_number,
					employee_id: stint.employee_id,
					service_started_on: stint.service_started_on,
					terms: { job_title: agreed.job_title, department: agreed.department },
					payroll: { identity_number: stint.employee_id?.identity_number }
				}
			};
		}),
		stints
	};
});

/** Reads the selected runs and downloads their salary listing: one workbook, a sheet each. */
export const exportSalaryListing = (
	ctx: Pick<PageContext, 'query'>,
	ids: readonly Id<'payroll_run'>[]
) =>
	listingRead(ctx.query, ids).pipe(
		Effect.flatMap((read) =>
			Effect.try({
				try: () => sheetsOf(read),
				catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
			})
		),
		Effect.flatMap((sheets) =>
			Effect.tryPromise({
				try: async () => {
					const first = sheets[0];
					if (first === undefined) return;
					const last = sheets.at(-1);
					await downloadWorkbook(
						workbookOf(sheets),
						`Salary listing ${first.company} ${first.period}${
							last === first ? '' : ` to ${last?.period ?? ''}`
						}.xlsx`
					);
				},
				catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
			})
		)
	);
