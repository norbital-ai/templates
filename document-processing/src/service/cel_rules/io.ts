import { compile, context, evaluate, type Json } from '@norbital-ai/fuselage';
import { Result } from 'effect';
import type { EvaluateRule } from '../checks/+service.js';
import {
	withKeys,
	type DocumentType,
	type ValidateRuleFormula
} from '../document_type/+service.js';

const compileRule = (sections: DocumentType['sections'], expression: string) =>
	compile(
		context(
			Object.fromEntries(
				withKeys(sections).map((section) => [
					section.key,
					{ kind: 'json', optional: true } as const
				])
			),
			{ numbers: 'float' }
		),
		expression,
		'bool'
	);

export const validateRuleFormula: ValidateRuleFormula = (sections, expression) => {
	const program = compileRule(sections, expression);
	return 'error' in program ? program.error : null;
};

export const evaluateRuleFormula: EvaluateRule = (
	sections,
	expression,
	roots: Readonly<Record<string, Json>>
) => {
	const program = compileRule(sections, expression);
	if ('error' in program) return 'error';
	const answer = Result.try(() => evaluate(program, roots)).pipe(Result.mapError(String));
	if (Result.isFailure(answer)) return 'error';
	return answer.success === true ? 'pass' : 'fail';
};
