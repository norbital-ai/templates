import { Effect, Option } from 'effect';
import { parse_classifier, type ClassifierConfig } from '@norbital-ai/fuselage';

export type { ClassifierConfig };

export const readClassifier = Effect.fnUntraced(function* (
	value: unknown
): Effect.fn.Return<ClassifierConfig> {
	const parsed = parse_classifier(value);
	if (Option.isSome(parsed)) return parsed.value ?? { enabled: true };
	yield* Effect.logWarning(
		'Invalid sys_integration.classifier payload; defaulting to { enabled: true }',
		{ value }
	);
	return { enabled: true };
});
