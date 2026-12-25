/**
 * brokerApp.ts — test support, not a test. The one app id every test that stands in
 * for the sign-in broker uses. It is shaped like the real one: 24 hex characters, like
 * the Mongo ObjectId the broker issues, so a test cannot pass on an id shape that
 * production never sees (lead-c review D5).
 */
export const TEST_APP_ID = '64f1a2b3c4d5e6f708192a3b';
