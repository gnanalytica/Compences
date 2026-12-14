import { fcHandler } from '@/lib/fc/routes';

// A complaint's photos are fetched from Field Companion before it is recorded
// (up to four, two at a time, 20 seconds each at most): suite contract §9.2.
export const maxDuration = 60;

// Signed by Field Companion; see src/lib/fc/handler.ts.
export const POST = fcHandler('act');
