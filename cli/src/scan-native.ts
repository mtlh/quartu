import type { ScannedJob } from './scan-shared.js';
import type { PosixBackendOpts } from './posix.js';

/**
 * Native-scheduler scan dispatch: Task Scheduler on Windows, the user
 * crontab on Linux/macOS. Both backends return the same ScannedJob shape
 * and obey the same opt-in contract (only Quartu-owned entries are
 * discovered; plaintext commands stay local).
 */
export function nativeSchedulerLabel(platform: string = process.platform): string {
	if (platform === 'win32') return 'Task Scheduler';
	if (platform === 'linux' || platform === 'darwin') return 'user crontab';
	return `unsupported platform (${platform})`;
}

function isPosix(platform: string): boolean {
	return platform === 'linux' || platform === 'darwin';
}

export async function scanNativeTasks(
	opts: PosixBackendOpts & { timezone?: string } = {}
): Promise<ScannedJob[]> {
	const platform = opts.platform ?? process.platform;
	if (platform === 'win32') {
		const { scanWindowsTasks } = await import('./scan-windows.js');
		return scanWindowsTasks();
	}
	if (isPosix(platform)) {
		// Lazy: keep the crontab backend graph out of this chunk's static graph.
		const { scanPosixTasks } = await import('./posix.js');
		return scanPosixTasks(opts);
	}
	throw new Error(
		`quartu scan/sync is supported on Windows, Linux, and macOS (got platform "${platform}").`
	);
}
