/**
 * Ops Metrics thresholds. Change them here; every calculation and label on
 * the page reads these values.
 */
export const OPS_CONFIG = {
  /** A gap longer than this between one person's actions ends a work session (seconds). */
  idleGapSeconds: 10 * 60,
  /** Credit for the last action of a session, since it has no following action to close it (seconds). */
  finalActionSeconds: 60,
  /** Hands-on steps longer than this are treated as interruptions: left out of the stats but counted (seconds). */
  stepCapSeconds: 30 * 60,
  /** Below this many samples a number is marked "Low sample". */
  lowSample: 10,
  /** Longest custom date range the page allows (days). The database allows 250 so the previous period fits. */
  maxRangeDays: 120,
  /** Orders count as on time when shipped by the end of this many business days after the order day (weekends excluded, no holidays). */
  onTimeBusinessDays: 1,
  /** A metric that got this much worse versus the previous period becomes an insight (fraction). */
  worsenedInsight: 0.2,
  /** Rows in a "View orders" panel. */
  drillDownRows: 200,
  /** Day boundaries and hour-of-day use this time zone. */
  timeZone: "America/New_York",
} as const;

export type OpsConfig = typeof OPS_CONFIG;
