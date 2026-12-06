import { automation } from '@norbital-ai/fuselage';
import { isJsonObject } from '../lib/foundation.js';
import { idOf, queryRows, valueText } from '../lib/reads.js';

/**
 * Annual reminder to every active user linked to an employee profile to review and update their personal particulars
 * and documents in Employee Self-Service. Runs on 1 January each year (and may be started manually by HR); deduplicated
 * once per year per profile.
 */
export default automation({
	description:
		'Notify all active HRMS users once per year to review and update their personal particulars and documents.',
	on: [{ cron: '0 9 1 1 *', zone: { model: 'entity', field: 'time_zone' } }],
	policies: ['payroll_execution'],
	run: function* (_, ctx) {
		const year = ctx.today.slice(0, 4);
		const targetZone =
			ctx.trigger.kind === 'system' && ctx.trigger.cause === 'cron' ? ctx.trigger.zone : undefined;
		const { employee_profile, entity } = yield* queryRows(ctx.query, {
			entity: { fields: ['id', 'time_zone'], limit: 10000 },
			employee_profile: {
				where: { user_id: { is_null: false } },
				fields: ['id', 'name', 'user_id'],
				employment: { fields: ['effective_range', 'entity_id'] },
				limit: 10000
			}
		});
		const zoneByEntity = new Map(
			entity.map((row) => [
				valueText(row, 'id'),
				typeof row.time_zone === 'string' && row.time_zone !== '' ? row.time_zone : ctx.tz
			])
		);
		const active = employee_profile.filter((row) => {
			if (typeof row.user_id !== 'string' || row.user_id === '') return false;
			const stints = Array.isArray(row.employment) ? row.employment.filter(isJsonObject) : [];
			if (stints.length === 0) return targetZone === undefined || targetZone === ctx.tz;
			return stints.some((stint) => {
				const range = isJsonObject(stint.effective_range) ? stint.effective_range : null;
				if (range != null && range.to != null && String(range.to) < ctx.today) return false;
				if (targetZone === undefined) return true;
				const stintZone = zoneByEntity.get(valueText(stint, 'entity_id')) ?? ctx.tz;
				return stintZone === targetZone;
			});
		});
		const notices = active.map((row) => ({
			title: `Annual personal particulars review (${year})`,
			description:
				'Please review and update your personal particulars and documents in Employee Self-Service.',
			to: [{ user: idOf('sys_user', row.user_id) }],
			link: { model: 'employee_profile' as const, id: idOf('employee_profile', row.id) },
			once: `annual-particulars:${year}:${valueText(row, 'id')}`
		}));
		if (notices.length > 0) yield* ctx.notify(notices);
	}
});
