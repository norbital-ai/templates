import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';

export default model('projects', {
	description: 'models.projects.description',
	icon: 'lucide:building-2',
	record_label:
		"record.project_number != null ? record.project_number + ' · ' + record.project_name : record.project_name",
	fields: {
		project_name: { kind: 'text' },
		project_number: { kind: 'text', optional: true },
		project_role: {
			kind: 'enum',
			values: ['main_contractor', 'subcontractor', 'specialist_contractor'],
			default: 'main_contractor'
		},
		client_id: {
			kind: 'ref',
			to: 'contacts',
			inverse: 'client_projects',
			optional: true,
			on_delete: 'set_null'
		},
		project_manager: { kind: 'ref', to: 'sys_user', optional: true },
		status: {
			kind: 'state',
			initial: 'active',
			states: {
				tendering: { to: ['active', 'cancelled'] },
				active: { to: ['tendering', 'on_hold', 'defects_liability', 'complete', 'cancelled'] },
				on_hold: { to: ['active', 'cancelled'] },
				defects_liability: { to: ['complete', 'active'] },
				complete: { to: ['defects_liability'] },
				cancelled: { to: ['tendering', 'active'] }
			}
		},
		schedule_range: { kind: 'period', of: 'date', optional: true },
		currency: { kind: 'currency', default: 'SGD' },
		autodesk_project_id: { kind: 'text', optional: true },
		bim_file: { kind: 'file', accept: ['*/*'], max: '250MiB', optional: true },
		bim_version: { kind: 'text', optional: true },
		bim_takeoff: {
			kind: 'file',
			accept: ['application/json'],
			max: '16MiB',
			optional: true,
			hidden: true
		},
		bim_takeoff_views: {
			kind: 'file',
			accept: ['image/jpeg'],
			max: '1MiB',
			many: true,
			optional: true,
			hidden: true
		},
		bim_status: {
			kind: 'enum',
			values: ['idle', 'pending_takeoff', 'analyzing', 'awaiting_review', 'ready', 'failed'],
			default: 'idle'
		},
		bim_revision: { kind: 'text', optional: true, hidden: true },
		bim_error: { kind: 'text', optional: true, hidden: true },
		bim_summary: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				fields: {
					schema: { kind: 'text' },
					asset_count: { kind: 'int' },
					storey_count: { kind: 'int' },
					storeys: { kind: 'text', many: true },
					analyzed_at: { kind: 'text' },
					asset_signatures: { kind: 'text', many: true, optional: true },
					upgraded_classes: { kind: 'int', optional: true },
					propagated_services: { kind: 'int', optional: true },
					multi_storey_splits: { kind: 'int', optional: true },
					dropped_duplicates: { kind: 'int', optional: true }
				}
			}
		},
		bim_compliance: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				fields: {
					checked_at: { kind: 'text' },
					total_rules: { kind: 'int' },
					pass_count: { kind: 'int' },
					warn_count: { kind: 'int' },
					fail_count: { kind: 'int' },
					score_pct: { kind: 'int' },
					findings: {
						kind: 'object',
						many: true,
						fields: {
							rule_code: { kind: 'text' },
							rule_name: { kind: 'text' },
							authority: {
								kind: 'enum',
								values: ['corenet_x', 'bca', 'scdf', 'pub', 'ura', 'company_sop']
							},
							severity: { kind: 'enum', values: ['error', 'warning', 'info'] },
							status: { kind: 'enum', values: ['pass', 'warning', 'fail'] },
							actual: { kind: 'text' },
							expected: { kind: 'text' },
							affected_count: { kind: 'int' },
							clause_ref: { kind: 'text', optional: true },
							remediation: { kind: 'text', optional: true },
							sample_express_ids: { kind: 'int', many: true, optional: true }
						}
					}
				}
			}
		},
		zones: { kind: 'custom', of: 'project_zones', optional: true },
		gfa_m2: { kind: 'decimal', scale: 2, optional: true },
		building_typology: {
			kind: 'enum',
			values: ['residential', 'non_residential', 'industrial'],
			optional: true
		},
		green_mark_target: {
			kind: 'enum',
			values: ['certified', 'gold_plus', 'platinum', 'sle', 'ze'],
			optional: true
		},
		sustainability_assessor: { kind: 'text', optional: true },
		bca_project_ref: { kind: 'text', optional: true },
		submission_gateway: {
			kind: 'enum',
			values: ['design', 'piling', 'construction', 'completion'],
			optional: true
		},
		qualified_person: { kind: 'text', optional: true },
		bim_manager: { kind: 'text', optional: true },
		bep_version: { kind: 'text', optional: true },
		conquas_band_target: { kind: 'text', optional: true },
		location: { kind: 'point', optional: true },
		address: { kind: 'text', optional: true },
		description: { kind: 'text', format: 'markdown', optional: true },
		open_task_count: {
			kind: 'count',
			of: 'tasks',
			where: { status: { in: ['todo', 'in_progress', 'blocked'] } }
		},
		active_contract_count: {
			kind: 'count',
			of: 'contracts',
			where: { status: { in: ['under_review', 'active'] } }
		},
		open_document_count: {
			kind: 'count',
			of: 'commercial_documents',
			where: { status: { in: ['issued', 'verified', 'certified', 'disputed'] } }
		}
	},
	constraints: {
		project_number: { unique: ['project_number'] },
		valid_gfa: { check: { or: [{ gfa_m2: { is_null: true } }, { gfa_m2: { gt: 0 } }] } },
		valid_bim_error: {
			check: {
				or: [
					{ bim_status: { eq: 'failed' }, bim_error: { is_null: false } },
					{ bim_status: { ne: 'failed' }, bim_error: { is_null: true } }
				]
			}
		},
		valid_bim_idle: {
			check: {
				or: [
					{ bim_file: { is_null: false } },
					{ bim_takeoff: { is_null: false } },
					{ bim_status: { eq: 'idle' } }
				]
			}
		}
	},
	indexes: { find: { text: ['project_name', 'project_number'] } },
	queries: {
		default: {
			fields: 'all',
			client_id: { fields: ['full_name', 'company_name'] },
			project_manager: { fields: ['name'] }
		},
		row: { fields: 'all' },
		/** What names a project and places work in it: a message is routed by it, a task's zone checked against it. */
		directory: {
			fields: ['project_name', 'project_number', 'status', 'currency', 'zones'],
			client_id: { fields: ['full_name', 'company_name'] }
		},
		/** What a BIM analysis works from: it waits on AI for minutes, and an edit of anything here meanwhile stops its write. */
		analysis: {
			fields: [
				'project_name',
				'currency',
				'bim_file',
				'bim_version',
				'bim_takeoff',
				'bim_takeoff_views',
				'bim_compliance',
				'bim_status'
			]
		},
		/** The Autodesk project each syncs with. */
		autodesk: { fields: ['autodesk_project_id'] }
	},
	create: {
		fields: {
			exclude: [
				'status',
				'bim_takeoff',
				'bim_takeoff_views',
				'bim_summary',
				'bim_compliance',
				'bim_status',
				'bim_revision',
				'bim_error'
			]
		},
		transform: function* (changes) {
			return changes.map(({ set, after }) => {
				if (after.bim_file == null) return set;
				return {
					...set,
					bim_version: after.bim_version?.trim() || 'P01',
					bim_status: 'pending_takeoff' as const,
					bim_revision: after.bim_file.id,
					bim_error: null
				};
			});
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes) {
			return changes.map((c) => {
				if (!c.changed('bim_file')) {
					if (c.changed('bim_takeoff') && c.after.bim_takeoff != null) {
						return {
							...c.set,
							bim_status: 'analyzing' as const,
							bim_revision: c.after.bim_takeoff.id,
							bim_error: null
						};
					}
					if (
						c.changed('bim_status') &&
						c.after.bim_status !== 'failed' &&
						c.after.bim_error != null
					) {
						return { ...c.set, bim_error: null };
					}
					if (
						c.changed('bim_error') &&
						c.after.bim_error != null &&
						c.after.bim_status !== 'failed'
					) {
						return { ...c.set, bim_status: 'failed' as const };
					}
					return c.set;
				}
				return {
					...c.set,
					bim_takeoff: null,
					bim_takeoff_views: null,
					bim_summary: null,
					bim_compliance: null,
					bim_error: null,
					bim_revision: c.after.bim_file?.id ?? null,
					bim_status: c.after.bim_file != null ? ('pending_takeoff' as const) : ('idle' as const)
				};
			});
		},
		effect: function* (changes, ctx) {
			const swapped = changes.filter((c) => c.changed('bim_file'));
			const changedProjectIds = swapped.map((c) => c.after.id);
			if (changedProjectIds.length === 0) return;
			const existing = (yield* ctx.query.cost_estimates({
				name: 'summary',
				where: { project_id: { in: changedProjectIds }, status: { ne: 'void' } },
				limit: changedProjectIds.length + 10
			})).rows;
			if (existing.length === 0) return;
			yield* ctx.update
				.cost_estimates(
					existing.map((est) => ({
						target: { id: est.id, revision: est.revision },
						set: { status: 'void' as const }
					})),
					{
						key: `bim-void-${swapped
							.map(
								(c) =>
									`${c.after.id}:${c.before.bim_file?.id ?? '-'}>${c.after.bim_file?.id ?? '-'}`
							)
							.join(',')}`
					}
				)
				.pipe(
					Effect.catchTag('ActRefused', (refused) =>
						refused.code === 'key_reuse' ? Effect.void : Effect.fail(refused)
					)
				);
		}
	}
});
