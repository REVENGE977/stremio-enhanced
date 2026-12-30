type LogLevel = 'info' | 'warn' | 'error';

const LEVEL_COLORS: Record<LogLevel, string> = {
    info: '\x1b[32m',
    warn: '\x1b[33m',
    error: '\x1b[31m',
};
const COLOR_RESET = '\x1b[39m';

// A small logger instead of a library: it's loaded by the main process and again by every page load, so
// it has to cost nothing to import.
function write(level: LogLevel, message: unknown, className?: string): void {
    const prefix = className === undefined || className === '' ? '' : `[ ${className} ] `;
    const line = `${LEVEL_COLORS[level]}${level.toUpperCase()}${COLOR_RESET}: ${prefix}${message}`;
    if (process.type === 'renderer' || !process.stdout) {
        console.log(line);
    } else {
        process.stdout.write(`${line}\n`);
    }
}

export const getLogger = (className?: string) => ({
    info: (message: unknown): void => write('info', message, className),
    warn: (message: unknown): void => write('warn', message, className),
    error: (message: unknown): void => write('error', message, className),
});

const logger = getLogger();

export default logger;
