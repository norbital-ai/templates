import { Effect, Option, Schema } from 'effect';

const ClassifierConfigSchema = Schema.Struct({
	enabled: Schema.Boolean,
	guidance: Schema.optionalKey(Schema.String)
});

export type ClassifierConfig = typeof ClassifierConfigSchema.Type;

export const readClassifier = Effect.fnUntraced(function* (
	value: unknown
): Effect.fn.Return<ClassifierConfig> {
	if (value == null) return { enabled: true };
	const decoded = Schema.decodeUnknownOption(ClassifierConfigSchema)(value);
	if (Option.isSome(decoded)) return decoded.value;
	yield* Effect.logWarning(
		'Invalid sys_integration.classifier payload; defaulting to { enabled: true }',
		{ value }
	);
	return { enabled: true };
});
