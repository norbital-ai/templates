import { model } from '@norbital-ai/fuselage';
import { TRADE_SPECIALTIES } from '../../../../lib/trades.js';
import { validateProjectZones } from '../../../../lib/zones.js';

export default model('tasks', {
	description: 'models.tasks.description',
	icon: 'lucide:list-checks',
	record_label: "record.task_code != null ? record.task_code + ' · ' + record.title : record.title",
	fields: {
		/** The activity's identifier in the source schedule (P6 activity ID, MS Project ID, ACC code). */
		task_code: { kind: 'text' },
		/** Position in the work breakdown structure: `3.1.2` sits under `3.1`, which sits under `3`. The programme's hierarchy. */
		wbs_path: { kind: 'text', optional: true },
		external_id: { kind: 'text', optional: true },
		title: { kind: 'text' },
		/** `bim`: builds the model elements in `bim_express_ids`; `adhoc`: work the model does not show. */
		kind: { kind: 'enum', values: ['bim', 'adhoc'], default: 'adhoc' },
		is_milestone: { kind: 'bool', default: false },
		zone: { kind: 'text', optional: true },
		trade_specialty: {
			kind: 'enum',
			values: [...TRADE_SPECIALTIES],
			default: 'general'
		},
		status: {
			kind: 'state',
			initial: 'todo',
			states: {
				todo: { to: ['in_progress', 'blocked', 'done', 'cancelled'] },
				in_progress: { to: ['blocked', 'done', 'todo', 'cancelled'] },
				blocked: { to: ['in_progress', 'todo', 'cancelled'] },
				done: { to: ['in_progress'] },
				cancelled: { to: ['todo'] }
			}
		},
		priority: {
			kind: 'enum',
			values: ['low', 'medium', 'high', 'critical'],
			default: 'medium'
		},
		baseline_range: { kind: 'period', of: 'date', optional: true },
		schedule_range: { kind: 'period', of: 'date', optional: true },
		actual_range: { kind: 'period', of: 'date', optional: true },
		progress_pct: { kind: 'decimal', scale: 1, default: 0 },
		/** A BIM task's IFC element expressIDs: the model isolates them when the task is selected, and the 4D timeline shows them. */
		bim_express_ids: { kind: 'int', many: true, optional: true },
		/** Classification-agnostic IFC GlobalIds (22-char GUIDs) matching the task's elements so bindings survive IFC re-exports. */
		bim_global_ids: { kind: 'text', many: true, optional: true },
		last_updated_on: { kind: 'date', optional: true },
		/** The task's body: anything worth writing down, with pictures pasted in (each stored in `attachments`). */
		description: { kind: 'text', format: 'markdown', images: 'attachments', optional: true },
		/** Pictures pasted into the task description or files attached from messages. */
		attachments: { kind: 'file', accept: ['*/*'], max: '20MiB', many: true, optional: true },
		project_id: { kind: 'ref', to: 'projects', inverse: 'tasks', owned: true },
		contract_id: {
			kind: 'ref',
			to: 'contracts',
			inverse: 'tasks',
			optional: true,
			on_delete: 'set_null'
		},
		assignee: { kind: 'ref', to: 'sys_user', optional: true },
		subcontractor_id: {
			kind: 'ref',
			to: 'contacts',
			inverse: 'tasks',
			optional: true,
			on_delete: 'set_null'
		},
		source_message_id: {
			kind: 'ref',
			to: 'project_messages',
			inverse: 'tasks',
			optional: true,
			on_delete: 'set_null'
		}
	},
	constraints: {
		task_code: { unique: ['project_id', 'task_code'], import_key: true },
		valid_progress: { check: { progress_pct: { gte: 0, lte: 100 } } }
	},
	indexes: {
		by_project_status: { on: ['project_id', 'status'] },
		find: { text: ['task_code', 'wbs_path', 'title', 'zone'] }
	},
	queries: {
		default: {
			fields: 'all',
			project_id: { fields: ['project_name', 'project_number'] },
			contract_id: { fields: ['contract_number', 'title'] },
			assignee: { fields: ['name'] },
			subcontractor_id: { fields: ['full_name', 'company_name', 'trade_specialty'] },
			source_message_id: { fields: ['subject', 'transport'] }
		},
		row: { fields: 'all' },
		/** The project's timeline and WBS: every task of it, without its body and files. */
		programme: {
			fields: [
				'project_id',
				'task_code',
				'wbs_path',
				'title',
				'kind',
				'is_milestone',
				'zone',
				'trade_specialty',
				'subcontractor_id',
				'status',
				'priority',
				'progress_pct',
				'schedule_range',
				'bim_express_ids',
				'last_updated_on'
			]
		},
		/** The columns a schedule file holds. */
		schedule: {
			fields: [
				'project_id',
				'task_code',
				'wbs_path',
				'title',
				'is_milestone',
				'schedule_range',
				'progress_pct',
				'trade_specialty',
				'external_id'
			]
		},
		/** What a message is matched to a task by, and what filing it moves. */
		filing: {
			fields: [
				'project_id',
				'task_code',
				'title',
				'status',
				'progress_pct',
				'schedule_range',
				'attachments'
			]
		},
		/** The model elements each task builds. */
		elements: {
			fields: [
				'project_id',
				'kind',
				'task_code',
				'title',
				'status',
				'bim_express_ids',
				'bim_global_ids'
			]
		},
		/** The codes a project has taken. */
		codes: { fields: ['project_id', 'task_code'] }
	},
	create: {
		fields: { exclude: ['status'] },
		filled: { fields: ['task_code'] },
		transform: function* (changes, ctx) {
			yield* validateProjectZones(changes, ctx);
			const isRemoteSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			const needsCode = changes.some((c) => !c.after.task_code?.trim());
			const nextByProject = new Map<string, number>();
			if (needsCode) {
				const projectIds = [...new Set(changes.map((c) => c.after.project_id))];
				// every allocated-style code of these projects, unpaged: a read past the cap fails rather than reissue a code
				const existing = (yield* ctx.query.tasks({
					name: 'codes',
					where: { project_id: { in: projectIds }, task_code: { like: 'T-%' } }
				})).rows;
				for (const row of existing) {
					const m = /^T-(\d+)$/i.exec(row.task_code.trim());
					const num = m ? Number(m[1]) : 0;
					const cur = nextByProject.get(row.project_id) ?? 0;
					if (num > cur) nextByProject.set(row.project_id, num);
				}
			}
			const allocatedCode = (projectId: string, raw: string | null | undefined) => {
				if (raw?.trim()) return raw.trim();
				const next = (nextByProject.get(projectId) ?? 0) + 1;
				nextByProject.set(projectId, next);
				return `T-${String(next).padStart(3, '0')}`;
			};
			if (isRemoteSync) {
				return changes.map(({ set, after }) => ({
					...set,
					...(after.task_code?.trim()
						? {}
						: { task_code: allocatedCode(after.project_id, after.task_code) })
				}));
			}
			return changes.map(({ set, after }) => ({
				...set,
				...(after.task_code?.trim()
					? {}
					: { task_code: allocatedCode(after.project_id, after.task_code) }),
				...(after.baseline_range == null && after.schedule_range != null
					? { baseline_range: after.schedule_range }
					: {})
			}));
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			yield* validateProjectZones(changes, ctx);
			const isRemoteSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			if (isRemoteSync) return changes.map(({ set }) => set);
			return changes.map((c) => {
				const updateDatePatch =
					c.changed('progress_pct', 'status') && !c.changed('last_updated_on')
						? { last_updated_on: ctx.today }
						: {};
				if (c.changed('status') && c.after.status === 'done') {
					const existing = c.after.actual_range;
					return {
						...c.set,
						...updateDatePatch,
						progress_pct: '100',
						...(existing?.to == null
							? {
									actual_range: {
										from: existing?.from ?? ctx.today,
										to: ctx.today
									}
								}
							: {})
					};
				}
				if (
					c.changed('status') &&
					c.after.status === 'in_progress' &&
					c.after.actual_range == null
				) {
					return {
						...c.set,
						...updateDatePatch,
						actual_range: { from: ctx.today, to: null }
					};
				}
				return { ...c.set, ...updateDatePatch };
			});
		}
	}
});
