import { Effect } from 'effect';
import type { AutomationCtx, FileRef } from '@norbital-ai/fuselage';
import type { BimComplianceFinding, ExtractedBimModel, SopRule } from '../bim_schema/+service.ts';
import {
	buildSemanticFailureFindings,
	parseSemanticComplianceVerdicts,
	prepareSemanticComplianceRequest,
	SEMANTIC_LINT_OUTPUT,
	SEMANTIC_LINT_SYSTEM_PROMPT,
	type SemanticLintResultItem
} from './+service.ts';

type SemanticLintInfer<F> = (request: {
	readonly mode: 'multi';
	readonly model: 'fast';
	readonly label: string;
	readonly system: string;
	readonly prompt: string;
	readonly files: readonly F[];
	readonly output: typeof SEMANTIC_LINT_OUTPUT;
}) => Effect.Effect<{ readonly results: readonly SemanticLintResultItem[] }, unknown>;

type InferOutcome =
	| { readonly ok: true; readonly results: readonly SemanticLintResultItem[] }
	| { readonly ok: false; readonly failure: unknown };

export function evaluateSemanticComplianceRules<F = FileRef>(input: {
	readonly extracted: ExtractedBimModel;
	readonly rules: readonly SopRule[];
	readonly pictures: ReadonlyMap<string, F>;
	readonly progress: AutomationCtx['progress'];
	readonly infer: SemanticLintInfer<F>;
}): Effect.Effect<readonly BimComplianceFinding[]> {
	return Effect.gen(function* () {
		const prepared = prepareSemanticComplianceRequest({
			extracted: input.extracted,
			rules: input.rules,
			pictures: input.pictures
		});
		const empty: readonly BimComplianceFinding[] = [];
		if (prepared === null) return empty;

		yield* input.progress({
			text: `Evaluating ${prepared.semanticRules.length} semantic BIM SOP rule(s) (${prepared.overviewCount} wide overviews + ${prepared.files.length - prepared.overviewCount} archetype renders)`,
			ratio: 0.9
		});

		const outcome: InferOutcome = yield* input
			.infer({
				mode: 'multi',
				model: 'fast',
				label: 'BIM · semantic SOP lint',
				system: SEMANTIC_LINT_SYSTEM_PROMPT,
				prompt: prepared.prompt,
				files: prepared.files,
				output: SEMANTIC_LINT_OUTPUT
			})
			.pipe(
				Effect.match({
					onFailure: (failure): InferOutcome => ({ ok: false, failure }),
					onSuccess: (value): InferOutcome => ({ ok: true, results: value.results })
				})
			);

		if (!outcome.ok) {
			yield* Effect.logWarning(outcome.failure);
			const reason =
				outcome.failure instanceof Error ? outcome.failure.message : String(outcome.failure);
			return buildSemanticFailureFindings(prepared.semanticRules, reason);
		}

		return parseSemanticComplianceVerdicts(
			input.extracted,
			prepared.semanticRules,
			outcome.results
		);
	});
}
