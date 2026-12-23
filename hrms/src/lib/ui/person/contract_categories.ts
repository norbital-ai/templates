import { isJsonObject } from '../../foundation.js';
import type { Law } from '../../../data/model/jurisdiction/service/law.js';

const list = (value: unknown): readonly string[] | undefined =>
	Array.isArray(value) && value.every((item): item is string => typeof item === 'string')
		? value
		: undefined;
const record = (value: unknown): Record<string, unknown> => (isJsonObject(value) ? value : {});

/**
 * The values a law allows in each category field of a person's terms and statutory parameters, by field name: its
 * settings lookup, then its `CONTRACT_CATEGORIES` rule.
 */
export const categoryValues = (
	law: Law | undefined
): Readonly<Record<string, readonly string[] | undefined>> => {
	const settingsLookup = record(law?.settings.lookup);
	const ruleLookup = record(
		law?.rows.registered_rule.find((row) => row.code === 'CONTRACT_CATEGORIES')?.lookup
	);
	const nested = record(ruleLookup['categories']);
	return {
		residency_status:
			list(ruleLookup['residency_statuses']) ??
			list(nested['residency_status']) ??
			list(ruleLookup['residency_status']),
		statutory_work_category:
			list(settingsLookup['statutory_work_categories']) ??
			list(ruleLookup['statutory_work_categories']) ??
			list(nested['statutory_work_category']) ??
			list(ruleLookup['statutory_work_category']) ??
			list(ruleLookup['work_classification']) ??
			list(ruleLookup['work_classifications']),
		work_classification:
			list(ruleLookup['work_pass_categories']) === undefined
				? undefined
				: list(ruleLookup['work_classifications']),
		work_authorisation_category: list(ruleLookup['work_pass_categories']),
		// a law that declares work regions takes one of them; one that declares none takes any text
		work_region: Object.keys(record(law?.settings.work_regions)).length
			? Object.keys(record(law?.settings.work_regions))
			: undefined
	};
};
