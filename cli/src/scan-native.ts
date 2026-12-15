import type { ScannedJob } from './scan-windows.js';
import { isPosixPlatform, scanPosixTasks, type PosixBackendOpts } from './posix.js';

/**
 * Native-scheduler scan dispatch: Task Scheduler on Windows, the user
 * crontab on Linux/macOS. Both backends return the same ScannedJob shape
 * and obey the same opt-in contract (only Quartu-owned entries are
 * discovered; plaintext commands stay local).
 */
export function nativeSchedulerLabel(platform: string = process.platform): string {
	if (platform === 'win32') return 'Task Scheduler';
	if (isPosixPlatform(platform)) return 'user crontab';
	return `unsupported platform (${platform})`;
}

export async function scanNativeTasks(
	opts: PosixBackendOpts & { timezone?: string } = {}
): Promise<ScannedJob[]> {
	const platform = opts.platform ?? process.platform;
	if (platform === 'win32') {
		const { scanWindowsTasks } = await import('./scan-windows.js');
		return scanWindowsTasks();
	}
	if (isPosixPlatform(platform)) {
		return scanPosixTasks(opts);
	}
	throw new Error(
		`quartu scan/sync is supported on Windows, Linux, and macOS (got platform "${platform}").`
	);
}
