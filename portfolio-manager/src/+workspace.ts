import { workspace } from '@norbital-ai/fuselage';
/**
 * A family office's book: holdings, the daily report and the agent that writes it. `tz` is the one place the zone is
 * set: the agent's 08:00 cron and the report's date follow it. The book's base currency is the `portfolio_settings`
 * row's (USD without one).
 */
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-US',
	languages: ['en', 'zh'],
	currency: 'USD',
	apps: ['portfolio', 'configuration'],
	/** The daily report's record view is rendered to PDF and sent with its summary. */
	convert: { to: ['pdf'] }
});
