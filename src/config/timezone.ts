// Brasília time for the whole process, whatever the host's zone (the VPS runs in UTC).
// Must be the first import of the entry point: RT codes, start/end times and move dates follow it.
export const APP_TZ = "America/Sao_Paulo";

process.env.TZ = APP_TZ;
