// Direct-import formal verification of report template variable placeholder validation.
import { validateReportTemplateBody } from './+service.ts';

type BodyCase = 'valid' | 'empty' | 'missing_report' | 'duplicate_report' | 'unknown_var';

let bodyCase: BodyCase = 'valid';

export function setBodyCase(next: BodyCase) {
	bodyCase = next;
}

/** Report templates require exactly one `{report}` placeholder and reject unknown variables or blank bodies. */
export function reportTemplateValidationExact() {
	const body =
		bodyCase === 'valid'
			? '<h1>{title} ({reference})</h1>{report}'
			: bodyCase === 'empty'
				? '   '
				: bodyCase === 'missing_report'
					? '<h1>{title}</h1>'
					: bodyCase === 'duplicate_report'
						? '{report}{report}'
						: '{report}{evil}';
	return validateReportTemplateBody(body) === (bodyCase === 'valid');
}
