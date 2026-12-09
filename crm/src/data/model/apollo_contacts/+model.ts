import { model } from '@norbital-ai/fuselage';

const text = { kind: 'text', optional: true } as const;

/**
 * The Apollo account's saved contacts, as its `apollo` sync reads them: one row per Apollo contact, already in a lead's
 * shape (its company, domain and PIC). Nothing else writes them; `import_leads` plans each new or changed one into the
 * company table, where it joins the company of its domain or name.
 */
export default model('apollo_contacts', {
	description: 'Apollo saved contacts, synced from Apollo: the source of Apollo leads.',
	icon: 'lucide:contact',
	record_label: 'record.company',
	fields: {
		company: { kind: 'text' },
		domain: text,
		website: text,
		industry: text,
		full_name: text,
		job_title: text,
		email: text,
		phone: text
	},
	outputs: { default: 'all' },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
