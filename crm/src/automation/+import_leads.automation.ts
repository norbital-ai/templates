import { Option, Schema } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { companyKey, IngestSheets, leadsFromSheet, planLeads, type Lead } from '../lib/leads.js';

/**
 * Leads into the one company table: an uploaded CSV or spreadsheet (started by a person), or the Apollo contacts the
 * Apollo sync just wrote (`apollo_contacts`). Every lead goes through the same plan: one company per domain and
 * `company_key`, one PIC per email; new companies are created as leads owned by the starter (or `owner`) with their
 * PICs, and researched by their create effect. A company another write stored meanwhile refuses the act (the companies
 * constraints), and the next run joins it.
 */
export default automation({
	description:
		'Imports leads from a CSV upload or the synced Apollo contacts, deduplicated by company domain and PIC email.',
	on: [{ model: 'apollo_contacts', verbs: ['create', 'update'] }],
	input: {
		file: {
			kind: 'file',
			accept: [
				'text/csv',
				'application/vnd.ms-excel',
				'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
			],
			max: '5MiB',
			optional: true
		},
		owner: { kind: 'ref', to: 'sys_user', optional: true }
	},
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	agent: 'confirm',
	run: function* (input, ctx) {
		const trigger = ctx.trigger;
		const owner =
			input.owner ??
			(trigger.kind === 'person' && trigger.actor.kind === 'member' ? trigger.actor.id : null);
		const leads: Lead[] = [];
		if (input.file != null) {
			const read = yield* ctx.convert.ingest(input.file);
			const sheet =
				read.kind === 'data'
					? Option.getOrUndefined(Schema.decodeUnknownOption(IngestSheets)(read.json))?.sheets[0]
					: undefined;
			if (sheet === undefined) return yield* ctx.refuse('errors.leads_unreadable');
			leads.push(...leadsFromSheet(sheet));
		} else if (
			trigger.kind === 'system' &&
			trigger.cause === 'write' &&
			trigger.model === 'apollo_contacts'
		) {
			// one sync page (at most 100 contacts) per run
			const synced = (yield* ctx.query({
				apollo_contacts: {
					where: { id: { in: [...trigger.records] } },
					fields: [
						'company',
						'domain',
						'website',
						'industry',
						'full_name',
						'job_title',
						'email',
						'phone'
					],
					limit: trigger.records.length
				}
			})).apollo_contacts.rows;
			leads.push(...synced);
		} else return yield* ctx.refuse('errors.leads_file_required');
		if (leads.length === 0) return;
		const domains = [
			...new Set(leads.flatMap((lead) => (lead.domain === null ? [] : [lead.domain])))
		];
		const keys = [...new Set(leads.map((lead) => companyKey(lead.company)))];
		const emails = [...new Set(leads.flatMap((lead) => (lead.email === null ? [] : [lead.email])))];
		// each lead names at most one stored company (unique domain and key) and one stored PIC (unique email)
		const stored = yield* ctx.query({
			companies: {
				where: { or: [{ domain: { in: domains } }, { company_key: { in: keys } }] },
				fields: ['company_key', 'domain'],
				limit: domains.length + keys.length
			},
			contacts: {
				output: 'crm',
				where: { email_key: { in: emails } },
				fields: ['email_key'],
				limit: Math.max(emails.length, 1)
			}
		});
		const plan = planLeads(
			leads,
			{
				companies: stored.companies.rows,
				emails: new Set(
					stored.contacts.rows.flatMap((row) => (row.email_key == null ? [] : [row.email_key]))
				)
			},
			{ source: input.file != null ? 'csv' : 'apollo', owner }
		);
		if (plan.companies.length > 0 || plan.contacts.length > 0)
			yield* ctx.act({ 'companies.create': plan.companies, 'contacts.create': plan.contacts });
		yield* ctx.progress({
			text: `${plan.companies.length} new leads, ${plan.contacts.length} PICs added to known companies, ${plan.skipped} duplicates skipped`
		});
	}
});
