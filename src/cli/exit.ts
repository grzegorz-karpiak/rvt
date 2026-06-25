/** Verification completed; nothing blocking (CLI spec §2). */
export const EXIT_OK = 0;
/** At least one blocking finding. */
export const EXIT_BLOCKED = 1;
/** No trustworthy result: usage error, unsupported project, refused format, I/O failure. */
export const EXIT_INCOMPLETE = 2;
/**
 * SIGINT. Stage 1 spawns no child processes, so Node's default signal handling
 * already exits with this code; the constant is reserved for the tools stage.
 */
export const EXIT_INTERRUPTED = 130;
