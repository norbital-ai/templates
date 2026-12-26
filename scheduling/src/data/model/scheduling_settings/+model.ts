import { model } from '@norbital-ai/fuselage';

const validReviewLink = (value: string | null | undefined) =>
	value == null ||
	/^https:\/\/(?:g\.page\/(?:r\/)?[\w-]+\/review|search\.google\.com\/local\/writereview\?placeid=[\w-]+|maps\.app\.goo\.gl\/[\w-]+)(?:[?&][^\s]*)?$/i.test(
		value
	);

/** Singleton scheduling and dispatch rules. Missing row falls back to `DEFAULTS` in `lib/matching.ts`. */
export default model('scheduling_settings', {
	description: 'models.scheduling_settings.description',
	icon: 'lucide:sliders-horizontal',
	record_label: 'record.name',
	fields: {
		name: { kind: 'text', default: 'Scheduling' },
		share_location: { kind: 'bool', default: true },
		rating_prompt: { kind: 'enum', values: ['off', 'top', 'history'], default: 'off' },
		rating_delay_hours: { kind: 'int', min: 0, max: 720, default: 0 },
		google_review_url: { kind: 'text', max: 500, optional: true },
		slot_interval_minutes: { kind: 'int', min: 15, max: 60, default: 30 },
		buffer_minutes: { kind: 'int', min: 0, max: 120, default: 15 },
		booking_horizon_days: { kind: 'int', min: 7, max: 60, default: 14 },
		eta_limit_minutes: { kind: 'int', min: 5, max: 240, default: 30 },
		eta_check_lead_minutes: { kind: 'int', min: 15, max: 240, default: 60 },
		shift_check_lead_minutes: { kind: 'int', min: 30, max: 720, default: 120 },
		shift_reply_minutes: { kind: 'int', min: 10, max: 240, default: 60 },
		free_change_hours: { kind: 'int', min: 0, max: 168, default: 24 }
	},
	constraints: {
		name: { unique: ['name'] },
		reply_inside_lead: {
			check: { shift_reply_minutes: { lt: { field: 'shift_check_lead_minutes' } } }
		}
	},
	queries: {
		default: 'all',
		provider: { fields: ['share_location', 'eta_limit_minutes'] },
		customer: { fields: ['rating_prompt', 'rating_delay_hours', 'google_review_url'] }
	},
	create: {
		fields: { exclude: ['name'] },
		transform: function* (changes, ctx) {
			const row = changes.findIndex(({ after }) => !validReviewLink(after.google_review_url));
			if (row >= 0)
				return yield* ctx.refuse('errors.google_review_url', { row, field: 'google_review_url' });
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: { exclude: ['name'] },
		transform: function* (changes, ctx) {
			const row = changes.findIndex(({ after }) => !validReviewLink(after.google_review_url));
			if (row >= 0)
				return yield* ctx.refuse('errors.google_review_url', { row, field: 'google_review_url' });
			return changes.map(({ set }) => set);
		}
	}
});
