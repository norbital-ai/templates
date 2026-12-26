import { Effect } from 'effect';
import { model, type Id, type WriteCtx } from '@norbital-ai/fuselage';

/** Work to do, with one owner, due date and native completion state. Calendar and reminders read these rows. */
export default model('tasks', {
	description: 'models.tasks.description',
	icon: 'lucide:list-checks',
	record_label: 'record.subject',
	fields: {
		subject: { kind: 'text' },
		kind: { kind: 'enum', values: ['task', 'follow_up'], default: 'task' },
		detail: { kind: 'text', format: 'markdown', optional: true },
		due_on: { kind: 'date' },
		attachments: { kind: 'file', many: true, optional: true, accept: ['*/*'], max: '20MiB' },
		owner: { kind: 'ref', to: 'sys_user', optional: true, default: { var: 'actor.id' } },
		status: {
			kind: 'state',
			initial: 'open',
			states: {
				open: { to: ['done', 'cancelled'] },
				done: { to: ['open'] },
				cancelled: { to: ['open'] }
			}
		},
		company: { kind: 'ref', to: 'companies', inverse: 'tasks', optional: true },
		project_id: { kind: 'ref', to: 'projects', inverse: 'tasks', optional: true },
		contact_id: { kind: 'ref', to: 'contacts', inverse: 'tasks', optional: true },
		meeting: { kind: 'ref', to: 'activities', inverse: 'action_items', optional: true },
		reminder: {
			kind: 'enum',
			values: ['none', 'before', 'due', 'overdue', 'escalated'],
			default: 'none'
		},
		reminded_at: { kind: 'instant', optional: true }
	},
	indexes: { by_status_due: { on: ['status', 'due_on'] }, find: { text: ['subject', 'detail'] } },
	queries: {
		default: {
			fields: 'all',
			company: { fields: ['name', 'stage'] },
			project_id: { fields: ['name'] },
			contact_id: { fields: ['full_name'] },
			owner: { fields: ['name'] },
			meeting: { fields: ['subject'] }
		},
		// what a reminder, a metric and the calendar say of a task
		due: {
			fields: ['subject', 'kind', 'due_on', 'status', 'reminder', 'owner', 'company', 'created_by'],
			company: { fields: ['name'] }
		}
	},
	create: {
		fields: { exclude: ['status', 'reminder', 'reminded_at'] },
		transform: function* (changes, ctx) {
			const companies = yield* taskCompanies(
				changes.map((c) => c.after),
				ctx
			);
			return changes.map((c, i) => ({ ...c.set, company: companies[i] ?? null }));
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const companies = yield* taskCompanies(
				changes.map((c) => c.after),
				ctx
			);
			return changes.map((c, i) => ({
				...c.set,
				company: companies[i] ?? null,
				...(c.changed('due_on') ||
				c.changed('owner') ||
				(c.changed('status') && c.after.status === 'open')
					? { reminder: 'none' as const, reminded_at: null }
					: {})
			}));
		}
	},
	// a wrong entry is an administrator's to remove, and no policy grants it; what still links to it holds it back
	delete: {}
});

function* taskCompanies(
	rows: readonly {
		readonly company?: Id<'companies'> | null;
		readonly project_id?: Id<'projects'> | null;
		readonly contact_id?: Id<'contacts'> | null;
	}[],
	ctx: WriteCtx<'tasks'>
) {
	const projectIds = [
		...new Set(rows.flatMap((r) => (r.project_id == null ? [] : [r.project_id])))
	];
	const contactIds = [
		...new Set(rows.flatMap((r) => (r.contact_id == null ? [] : [r.contact_id])))
	];
	if (projectIds.length === 0 && contactIds.length === 0)
		return rows.map((value) => value.company ?? null);
	const { projects, contacts } = yield* Effect.all(
		{
			projects:
				projectIds.length === 0
					? Effect.succeed({ rows: [] })
					: ctx.query.projects({ name: 'card', where: { id: { in: projectIds } } }),
			contacts:
				contactIds.length === 0
					? Effect.succeed({ rows: [] })
					: ctx.query.contacts({ name: 'card', where: { id: { in: contactIds } } })
		},
		{ concurrency: 'unbounded' }
	);
	const result = [];
	for (const [row, value] of rows.entries()) {
		const project = projects.rows.find((p) => p.id === value.project_id)?.company_id;
		const contact = contacts.rows.find((c) => c.id === value.contact_id)?.company_id;
		const company = project ?? contact ?? value.company ?? null;
		if (
			(project != null && contact != null && project !== contact) ||
			(value.company != null && company !== value.company)
		)
			return yield* ctx.refuse('errors.task_context', { row });
		result.push(company);
	}
	return result;
}
