// A long-server's leave, right every day: see `every_day_kit.ts`.
import { describe } from '@effect/vitest';
import { everyDay } from './every_day_kit.ts';

describe('the amount a long-server is owed is right on every day it can move', () =>
	everyDay('long-server'));
