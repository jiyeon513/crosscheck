// Timing and limit rules. These are enforced by code (agents/meeting.ts), not by prompts.
// Change the numbers here, not inside the prompts.

export type Rules = {
  /** Ideation: the moderator looks for a missing angle after the group chat is silent this long. */
  silenceMs: number;
  /** ...and only if at least this many user messages exist. */
  minIdeasBeforeAngle: number;
  /** ...and at most this many automatic angle questions between two recorded decisions (the count restarts after each). */
  maxAnglesPerRound: number;
  /** A further angle in the same round waits for at least this many new user messages after the last one. */
  minMessagesBetweenAngles: number;
  /** A personal agent waits this long before it makes another unprompted suggestion to the same user. */
  suggestionCooldownMs: number;
  /** An agreement check is compared with the answers so far after this long (needs 2+ answers). */
  checkTimeoutMs: number;
  /** How many recent group messages the agents read. */
  groupContextMessages: number;
  /** How many recent private turns a personal agent reads. */
  privateContextTurns: number;
  /** A decision about something else replaces the open check only while fewer than this share of members have answered it; otherwise it is checked next. */
  supersedeBelowAnswered: number;
  /** A proposal opens a check only after a different member takes it up (false = the old rule: a proposal is enough). */
  requireUptake: boolean;
};

export const DEFAULT_RULES: Rules = {
  silenceMs: 60_000,
  minIdeasBeforeAngle: 2,
  maxAnglesPerRound: 2,
  minMessagesBetweenAngles: 3,
  suggestionCooldownMs: 30_000,
  checkTimeoutMs: 180_000,
  groupContextMessages: 60,
  privateContextTurns: 30,
  supersedeBelowAnswered: 0.5,
  requireUptake: true,
};
