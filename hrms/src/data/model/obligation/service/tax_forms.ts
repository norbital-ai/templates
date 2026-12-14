import { zipSync, strToU8 } from 'fflate';
import { isJsonObject, numberOf } from '../../../../lib/foundation.js';
import { ASSET_BASE } from '../../../../lib/ui/asset_base.js';
import type { Law } from '../../jurisdiction/service/law.js';
import { cp8dLine, cp8dName } from './cp8d.js';
import { EA_TEMPLATE, eaAnswers, fillEa } from './form_ea.js';
import { fillIr8a, IR8A_PEOPLE, IR8A_TEMPLATE } from './ir8a.js';
import { at, type TaxPerson } from './tax_people.js';
import { digest, employerId, included, issues, type Extras, type Review } from './annual.js';
import { bpa1, excelBytes, inputBook, schedules } from './annual_workbook.js';
import { employeePdf, phReturn, type Source } from './annual_documents.js';

export const template: Source = async (name) => {
	const res = await fetch(ASSET_BASE + '/' + name);
	if (!res.ok) throw new Error('Cannot load ' + name);
	return new Uint8Array(await res.arrayBuffer());
};
export const portalSteps: Record<string, string> = {
	SG: 'Import IR8A in myTax. Complete applicable benefits and equity schedules in AIS. Verify the imported totals and submit once per employer. Revisions contain full values. Use revision mode for corrected records and check deletions separately.',
	MY: 'Issue each Form EA privately. Import CP8D and complete the employer declaration in MyTax. Retain the Form E acknowledgement.',
	ID: 'Validate the A1Bulk XML in Coretax. Reconcile each result and issue the certificates returned by Coretax. Check leavers separately.',
	PH: 'Check minimum-wage status and prior employment. Reconcile 1601-C remittances on 1604-C. Validate the Alphalist in BIR software and sign the 2316 copies.',
	JP: 'Check year-end reliefs and dependants on each withholding slip. Complete the statutory summary and municipal salary reports separately.',
	TH: 'Check the 50 bis copies and complete PND1 Kor in the Revenue Department service.',
	TW: 'Check income codes and residency in the withholding schedule. Generate the official statements in the tax service.',
	VN: 'Confirm authorisations, dependants and income categories. Complete the 05/QTT-TNCN return in the tax service.',
	CN: 'Give employees their income details for individual reconciliation. Confirm authority before acting on behalf of an employee.'
};
export type Packet = { bytes: Uint8Array; fingerprint: string; people: readonly TaxPerson[] };
export const generate = async (
	r: Review,
	x: Extras,
	law: Law,
	issued: string,
	version: number,
	source: Source = template
): Promise<Packet> => {
	const stops = issues(r, x);
	if (stops.length) throw new Error(stops[0]);
	const { country: c, tax } = r,
		files: Record<string, Uint8Array> = {};
	const people = tax.people.filter((p) => included(c, p));
	const fingerprint = await digest(r, x);
	files['Review/Breakdown.xlsx'] = await excelBytes(schedules(r, x));
	files['Review/Additional details.xlsx'] = await excelBytes(inputBook(r, x));
	files['Read first.txt'] = strToU8(
		[
			tax.company.name,
			tax.year + ' / ' + c + ' / ' + (version === 1 ? 'Original' : 'Revision ' + version),
			portalSteps[c],
			'Review files are payroll worksheets. Only the authority can acknowledge submission. Check all drafts before signing or issuing.',
			fingerprint
		].join('\r\n')
	);
	if (c === 'SG') {
		const blank = await source(IR8A_TEMPLATE);
		for (let i = 0; i < people.length; i += IR8A_PEOPLE) {
			files['Employer/IR8A ' + tax.year + ' batch ' + String(i / IR8A_PEOPLE + 1) + '.xlsx'] =
				fillIr8a(blank, people.slice(i, i + IR8A_PEOPLE), x);
		}
	}
	const reliefs = at(
		law.rows.statutory_contribution_catalog.find((row) => row.code === 'PCB')?.lookup,
		'child_reliefs'
	);
	const child_reliefs = isJsonObject(reliefs) ? reliefs : {};
	if (c === 'MY') {
		const retirement_age =
			numberOf(
				at(
					law.rows.registered_effect.find((row) => at(row.lookup, 'form') === 'CP8D')?.lookup,
					'retirement_age'
				)
			) ?? 60;
		files['Employer/' + cp8dName(employerId(r, x), tax.year)] = strToU8(
			people.map((p) => cp8dLine(p, { retirement_age, child_reliefs })).join('\r\n') + '\r\n'
		);
	}
	const loaded = new Map<string, Uint8Array>();
	const load: Source = async (name) => {
		const bytes = loaded.get(name) ?? (await source(name));
		loaded.set(name, bytes);
		return bytes;
	};
	if (c === 'ID') files['Employer/BPA1.xml'] = strToU8(bpa1(r, x));
	if (c === 'PH') files['Employer/1604-C for review.pdf'] = await phReturn(r, x, load, version > 1);
	for (const [i, p] of people.entries()) {
		const bytes =
			c === 'MY'
				? await fillEa(
						await load(EA_TEMPLATE),
						eaAnswers(p, {
							serial: i + 1,
							year: tax.year,
							company: {
								...tax.company,
								parameters: { ...tax.company.parameters, lhdn_employer_number: employerId(r, x) }
							},
							child_reliefs,
							issued
						})
					)
				: await employeePdf(r, x, p, load);
		if (bytes) {
			const file =
				(['CN', 'VN', 'TW', 'ID'].includes(c) ? 'Review/Income summaries/' : 'Employee copies/') +
				p.number.replaceAll(/[^a-zA-Z0-9_-]/g, '_') +
				'.pdf';
			if (files[file]) throw new Error('Duplicate employee file name. Check employee numbers.');
			files[file] = bytes;
		}
	}
	return { bytes: zipSync(files, { level: 1 }), fingerprint, people };
};
