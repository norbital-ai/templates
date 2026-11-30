import { model } from '@norbital-ai/fuselage';
/**
 * The one starter model: a note with a title and a body, read-only (no write contract). Replace it, or delete its folder
 * once the first real model exists. The build refreshes the catalogue counts.
 */
export default model('notes', {
	description: 'A free-form note written in this workspace.',
	icon: 'lucide:sticky-note',
	record_label: 'record.title',
	fields: {
		title: { kind: 'text' },
		body: { kind: 'text', optional: true }
	},
	outputs: { default: { fields: 'all' } }
});
