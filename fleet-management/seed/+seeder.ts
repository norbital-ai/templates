import { seeder } from '@norbital-ai/fuselage';

/** The demo's private rows, which no release carries. */
export default seeder({ bank: { tree: 'fleet-management', start: ['check_fleet_health'] } });
