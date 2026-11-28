import { Option, Schema } from 'effect';

const ClassifierConfigSchema = Schema.Struct({
	enabled: Schema.Boolean,
	guidance: Schema.optionalKey(Schema.String)
});

export type ClassifierConfig = typeof ClassifierConfigSchema.Type;

export const readClassifier = (value: unknown): ClassifierConfig =>
	Option.getOrElse(Schema.decodeUnknownOption(ClassifierConfigSchema)(value), () => ({
		enabled: true
	}));

export const autoProcessEnabled = (value: unknown): boolean => readClassifier(value).enabled;
