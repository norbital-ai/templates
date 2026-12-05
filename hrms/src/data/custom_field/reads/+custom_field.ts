import { custom_field } from '@norbital-ai/fuselage';

export default custom_field({
	description:
		'The rows a registered rule or effect reads before it runs: one layer per model, its filter, the row limit and the fields it keeps. Every layer is read once for the whole batch.',
	shape: {
		kind: 'record',
		of: {
			kind: 'object',
			fields: {
				where: {
					kind: 'json',
					optional: true
				},
				limit: {
					kind: 'number',
					optional: true,
					min: 1
				},
				fields: {
					kind: 'text',
					many: true,
					optional: true
				}
			}
		}
	},
	validate: (value) =>
		Object.entries(value).some(
			([, layer]) => layer != null && typeof layer.limit === 'number' && layer.limit < 1
		)
			? 'A read layer takes at least one row.'
			: undefined
});
