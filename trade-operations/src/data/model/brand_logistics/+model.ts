import { Effect } from 'effect';
import { model, type Id, type Row, type WriteCtx } from '@norbital-ai/fuselage';

const logisticsTeams = { where: { policies: { has: 'logistics' } }, fields: ['id'] } as const;

const isLogisticsStaff = (
	users: readonly Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>[],
	teams: readonly Pick<Row<'sys_team'>, 'id'>[],
	id: Id<'sys_user'>
) => users.some((u) => u.id === id && u.active && teams.some((team) => team.id === u.team));

const noStaff = { users: [] as const, teams: [] as const };

const verifyHandlers = Effect.fnUntraced(function* (
	ctx: WriteCtx<'brand_logistics'>,
	handlers: readonly Id<'sys_user'>[]
) {
	if (!handlers.length) return noStaff;
	const unique = [...new Set(handlers)];
	const { sys_user, sys_team } = yield* ctx.query({
		sys_user: {
			where: { id: { in: unique } },
			fields: ['team', 'active'],
			limit: unique.length
		},
		sys_team: logisticsTeams
	});
	return { users: sys_user.rows, teams: sys_team.rows };
});

export default model('brand_logistics', {
	description: 'models.brand_logistics.description',
	icon: 'lucide:truck',
	record_label: 'record.brand',
	fields: {
		brand: { kind: 'text' },
		logistics_handler: {
			kind: 'ref',
			to: 'sys_user',
			where: { active: { eq: true } }
		},
		notes: { kind: 'text', optional: true }
	},
	constraints: {
		unique_brand: { unique: ['brand'], import_key: true }
	},
	indexes: {
		search: { text: ['brand'] },
		by_handler: { on: ['logistics_handler'] }
	},
	outputs: {
		default: {
			fields: 'all',
			logistics_handler: { fields: ['name'] }
		}
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const { users, teams } = yield* verifyHandlers(
				ctx,
				changes.map(({ after }) => after.logistics_handler)
			);
			const out = [];
			for (const [i, { set, after }] of changes.entries()) {
				const brand = after.brand.trim();
				if (!brand) return yield* ctx.refuse('errors.brand_required', { row: i, field: 'brand' });
				if (!isLogisticsStaff(users, teams, after.logistics_handler))
					return yield* ctx.refuse('errors.logistics_handler', {
						row: i,
						field: 'logistics_handler'
					});
				out.push({ ...set, brand });
			}
			return out;
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const handlers = changes.flatMap(({ set }) =>
				set.logistics_handler ? [set.logistics_handler] : []
			);
			const { users, teams } = yield* verifyHandlers(ctx, handlers);
			const out = [];
			for (const [i, { set, after }] of changes.entries()) {
				const brand = after.brand.trim();
				if (!brand) return yield* ctx.refuse('errors.brand_required', { row: i, field: 'brand' });
				if (
					set.logistics_handler !== undefined &&
					!isLogisticsStaff(users, teams, set.logistics_handler)
				)
					return yield* ctx.refuse('errors.logistics_handler', {
						row: i,
						field: 'logistics_handler'
					});
				out.push({ ...set, ...(set.brand !== undefined ? { brand } : {}) });
			}
			return out;
		}
	},
	delete: {}
});
