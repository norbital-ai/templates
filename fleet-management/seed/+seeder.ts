import { seeder } from '@norbital-ai/fuselage';

/** The demo's private rows: `seed_bank/fleet-management/rows/**`. */
export default seeder({ bank: { tree: 'fleet-management', start: ['check_fleet_health'] } });
