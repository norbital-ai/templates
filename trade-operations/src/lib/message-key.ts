import type { MessageKey } from '@norbital-ai/fuselage';
import catalogue from '../i18n/+messages.js';

export const isMessageKey = (key: string): key is MessageKey => Object.hasOwn(catalogue, key);
