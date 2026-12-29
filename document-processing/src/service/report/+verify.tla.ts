// Direct-import formal verification of deterministic HTML report rendering and filename sanitization.
import { fileName, report, type ReportLanguage, type ReportMessages } from './+service.ts';

let language: ReportLanguage = 'en';
let hasCorrection = false;
let hasChecks = true;

export function setReportCase(
	nextLang: ReportLanguage,
	correctedFlag: boolean,
	checksFlag: boolean
) {
	language = nextLang;
	hasCorrection = correctedFlag;
	hasChecks = checksFlag;
}

const MESSAGES: ReportMessages = {
	'check.rule_unread': 'unread',
	'check.lookup_unread': 'lookup unread',
	'check.missing': 'missing',
	'check.broken': 'broken',
	'check.no_code': 'no code',
	'check.not_listed': '{code} not listed',
	'check.no_reference': 'no ref',
	'check.not_a_number': 'nan',
	'check.different': '{read} != {reference}',
	'check.too_high': '{read} > {reference}',
	'check.too_low': '{read} < {reference}',
	'check.too_far': 'too far',
	'check.agrees': 'ok',
	'check.not_answered': 'not answered',
	'check.no_evidence': 'no evidence',
	'check.unreadable': 'unreadable',
	'models.documents.fields.status.needs_review': 'To review',
	'models.documents.fields.status.approved': 'Approved',
	'models.documents.fields.status.rejected': 'Rejected',
	'models.documents.fields.status.reading': 'Reading',
	'models.documents.fields.status.failed': 'Failed',
	'report.pass': 'Passed',
	'type.warning': 'Warning',
	'type.error': 'Failed',
	'values.yes': 'Yes',
	'values.no': 'No',
	'models.documents.fields.document_type_id': 'Type',
	'models.documents.fields.status': 'Status',
	'models.documents.fields.reviewed_by': 'Reviewer',
	'models.documents.fields.review_note': 'Note',
	'check.none': 'No checks',
	'report.changed': 'Corrected values marked *',
	'tab.checks': 'Checks'
};

/** Report HTML encodes language, orders failed checks ahead of passed checks, marks corrections, and sanitizes filenames. */
export function reportHtmlAndFilenameSound() {
	const html = report(
		{
			doc_no: 'DOC-2026-0001',
			title: '<Invoice & #1>',
			status: 'needs_review',
			extracted: { header: { total: 1200.5, issued: '2026-06-01' } },
			corrections: hasCorrection ? [{ path: 'header.total', value: 1500 }] : [],
			checks: hasChecks
				? [
						{ kind: 'rule', name: 'PassCheck', status: 'pass' },
						{ kind: 'rule', name: 'FailCheck', status: 'fail', problem: 'broken' }
					]
				: [],
			review_note: null,
			reviewer: null,
			type: {
				title: 'Invoice',
				sections: [
					{
						key: 'header',
						title: 'Header',
						fields: [
							{ key: 'total', title: 'Total', type: 'number', unit: 'SGD' },
							{ key: 'issued', title: 'Issued', type: 'date' }
						]
					}
				]
			}
		},
		language,
		MESSAGES
	);
	if (!html.includes(`<html lang="${language}">`)) return false;
	if (html.includes('<Invoice')) return false;
	const hasFootnote = html.includes('Corrected values marked *');
	if (hasFootnote !== hasCorrection) return false;
	if (hasChecks) {
		const failPos = html.indexOf('FailCheck');
		const passPos = html.indexOf('PassCheck');
		if (failPos < 0 || passPos < 0 || failPos >= passPos) return false;
	} else if (!html.includes('No checks')) {
		return false;
	}
	const name = fileName({ doc_no: 'DOC-2026-0001', title: '  <Invoice & #1>  ' });
	return name === 'DOC-2026-0001-Invoice-1';
}
