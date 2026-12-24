import type { Id, StartOutput } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { DateTime } from 'effect';

/**
 * What the server answers a punch (`kiosk_punch`): it stamps the time, finds the work day and the shift, writes the
 * roster day's clock and says what the station shows. The station sends who punched and its company, nothing else.
 */
export type Punch = StartOutput<'kiosk_punch'>;

export const punchTime = (locale: string, time: string): string =>
	new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(
		DateTime.toDateUtc(DateTime.makeUnsafe(time))
	);

/** Why nothing was recorded for a person the day does not roster. */
export const notRostered = (
	ctx: Pick<PageContext, 't'>,
	{ reason, detail }: Extract<Punch, { outcome: 'not_rostered' }>
): string => {
	if (reason === 'LEAVE') return ctx.t('kiosk.not_scheduled_leave');
	if (reason === 'HOLIDAY')
		return detail
			? ctx.t('kiosk.not_scheduled_holiday_named', { name: detail })
			: ctx.t('kiosk.not_scheduled_holiday');
	return detail
		? ctx.t('kiosk.not_scheduled_rest_named', { shift: detail })
		: ctx.t('kiosk.not_scheduled_rest');
};

/** The faces a station matches against: the approved enrollments of people who work at its legal employer. */
export const stationFacesRead = (entity: Id<'entity'>) =>
	({
		employee_profile: {
			output: 'faces',
			where: {
				employment: { some: { entity_id: { eq: entity } } }
			},
			fields: ['name', 'face_embedding', 'face_templates'],
			limit: 10000
		}
	}) as const;

/** The people a station's manual search lists: only people with an employment at its legal employer. */
export const stationPeopleSearchRead = (entity: Id<'entity'>, search: string) =>
	({
		employee_profile: {
			output: 'kiosk',
			where: { employment: { some: { entity_id: { eq: entity } } } },
			search,
			fields: ['name'],
			employment: { where: { entity_id: { eq: entity } }, fields: ['employee_number'] },
			limit: 20
		}
	}) as const;
