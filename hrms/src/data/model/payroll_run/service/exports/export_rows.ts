import { Effect } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import { idOf, idsOf, queryRows, type Reader } from '../../../../../lib/reads.js';
import { Refusal, isJsonObject } from '../../../../../lib/foundation.js';
import { PROFILE_FIELDS, employmentOn, partsIn } from '../../../employee_profile/service/person.js';
import type { PayrollExportRow } from './export_format.js';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const amount = (value: unknown): number =>
	typeof value === 'number' && Number.isFinite(value) ? value : 0;

/**
 * Resolve one run's payments for a file export: payslips, each stint as it stood at the period's end, and the run's
 * currency.
 */
export const exportRows = Effect.fn('payroll.exportRows')(function* (
	read: Reader,
	runId: Id<'payroll_run'>
) {
	const first = yield* queryRows(read, {
		payroll_run: { where: { id: { eq: runId } }, limit: 1 },
		payslip: { where: { payroll_run_id: { eq: runId } }, limit: 10000 }
	});
	const run = (first.payroll_run ?? [])[0];
	if (run === undefined) return [];
	const slips = first.payslip ?? [];
	const employmentIds = idsOf(
		'employment',
		slips.map((row) => row.employment_id)
	);

	const second = yield* queryRows(read, {
		jurisdiction: { fields: ['code', 'currency'], limit: 20 },
		entity: { where: { id: { eq: idOf('entity', run.entity_id) } }, limit: 1 },
		employment: { where: { id: { in: employmentIds } }, limit: 10000 },
		contract_terms: { where: { employment_id: { in: employmentIds } }, limit: 10000 },
		employee_profile: {
			where: { employment: { some: { id: { in: employmentIds } } } },
			fields: [...PROFILE_FIELDS, 'name'],
			limit: 10000
		}
	});
	const closes = text(isJsonObject(run.salary_coverage) ? run.salary_coverage.to : undefined);
	const entity = (second.entity ?? [])[0];
	// a run is paid in the currency of its company's jurisdiction
	const currency = text(
		(second.jurisdiction ?? []).find((row) => row.code === entity?.settings_code)?.currency
	);
	const entityName = text(entity?.name);
	const stints = new Map(partsIn(second).map((parts) => [text(parts.stint.id), parts]));

	const rows = slips.flatMap((slip): PayrollExportRow[] => {
		const parts = stints.get(text(slip.employment_id));
		const contract = parts === undefined ? undefined : employmentOn(parts, closes),
			bank = contract !== undefined && isJsonObject(contract.bank) ? contract.bank : {};
		const method = text(
			contract !== undefined && isJsonObject(contract.terms)
				? contract.terms.wage_payment_method
				: undefined
		);
		// the bank pays only what is owed by transfer: nothing to pay, or paid in cash, by cheque or digitally, is no line
		if (amount(slip.net_pay) <= 0 || (method !== '' && method !== 'BANK')) return [];
		const person = parts?.profile ?? {};
		const bankAccountName = text(bank.bank_account_name) || text(person.name);
		return [
			{
				payroll_run_id: runId,
				employee_number: text(contract?.employee_number),
				employee_name: text(person.name),
				entity_name: entityName,
				bank_name: text(bank.bank_name),
				bank_code: text(bank.bank_code),
				bank_account_number: text(bank.bank_account_number),
				bank_account_name: bankAccountName,
				currency,
				net_pay: amount(slip.net_pay)
			}
		];
	});
	// a payee with no account would be a blank line the bank rejects or misroutes: the whole file waits for it
	const missing = rows
		.filter((row) => row.bank_code.trim() === '' || row.bank_account_number.trim() === '')
		.map((row) => row.employee_number || row.employee_name);
	if (missing.length > 0)
		return yield* Effect.fail(
			new Refusal({
				message: `No bank code or account number for ${missing.join(', ')}. Add it on their profile, or set their wage payment method to cash, cheque or digital.`
			})
		);
	return rows;
});
