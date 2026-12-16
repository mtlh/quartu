import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	httpStatusCodeFromRun,
	jobStatusBadge,
	normalizeHttpStatusCode,
	parseHttpStatusCodeFromOutput,
	runStatusBadge
} from './status-code.ts';

describe('normalizeHttpStatusCode', () => {
	it('accepts integer codes in 100–599', () => {
		assert.equal(normalizeHttpStatusCode(200), 200);
		assert.equal(normalizeHttpStatusCode(100), 100);
		assert.equal(normalizeHttpStatusCode(599), 599);
	});

	it('rejects anything else', () => {
		for (const bad of [null, undefined, '200', 99, 600, 200.5, NaN]) {
			assert.equal(normalizeHttpStatusCode(bad), null);
		}
	});
});

describe('parseHttpStatusCodeFromOutput', () => {
	it('parses the code from an HTTP run stdout first line', () => {
		assert.equal(parseHttpStatusCodeFromOutput('HTTP 200 https://example.com'), 200);
		assert.equal(parseHttpStatusCodeFromOutput('HTTP 503\nbody'), 503);
		assert.equal(parseHttpStatusCodeFromOutput('HTTP 404'), 404);
	});

	it('rejects output without a valid HTTP code line', () => {
		for (const out of [null, undefined, '', 'ok', 'HTTP 99 x', 'HTTP 600 x', 'x HTTP 200']) {
			assert.equal(parseHttpStatusCodeFromOutput(out), null);
		}
	});
});

describe('httpStatusCodeFromRun', () => {
	it('prefers the stored column and falls back to stdout', () => {
		assert.equal(httpStatusCodeFromRun({ httpStatusCode: 201, stdout: 'HTTP 500 x' }), 201);
		assert.equal(httpStatusCodeFromRun({ httpStatusCode: null, stdout: 'HTTP 200 x' }), 200);
		assert.equal(httpStatusCodeFromRun({ httpStatusCode: undefined, stdout: 'HTTP 404' }), 404);
		assert.equal(httpStatusCodeFromRun({ httpStatusCode: null, stdout: '' }), null);
	});
});

describe('jobStatusBadge', () => {
	it('colours by HTTP status class when a code was recorded', () => {
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'ok', code: 200 }), {
			label: '200 ok',
			className: 'ok'
		});
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'ok', code: 301 }), {
			label: '301 ok',
			className: 'info'
		});
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'failed', code: 404 }), {
			label: '404 failed',
			className: 'warn'
		});
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'failed', code: 503 }), {
			label: '503 failed',
			className: 'failed'
		});
	});

	it('never shows the success colour for a failed run', () => {
		// 200 received but the run failed (expected-status / body-prefix mismatch).
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'failed', code: 200 }), {
			label: '200 failed',
			className: 'failed'
		});
	});

	it('falls back to lastStatus colour without a code', () => {
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'ok', code: null }), {
			label: 'ok',
			className: 'ok'
		});
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'failed', code: null }), {
			label: 'failed',
			className: 'failed'
		});
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'unknown', code: null }), {
			label: 'unknown',
			className: ''
		});
		assert.deepEqual(jobStatusBadge({ enabled: true, status: null, code: null }), {
			label: 'unknown',
			className: ''
		});
	});

	it('disabled wins over everything; running is its own colour', () => {
		assert.deepEqual(jobStatusBadge({ enabled: false, status: 'ok', code: 200 }), {
			label: 'disabled',
			className: 'off'
		});
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'running', code: 200 }), {
			label: 'running',
			className: 'running'
		});
	});

	it('ignores out-of-range stored codes', () => {
		assert.deepEqual(jobStatusBadge({ enabled: true, status: 'ok', code: 99 }), {
			label: 'ok',
			className: 'ok'
		});
	});
});

describe('runStatusBadge', () => {
	it('prefers the HTTP code when recorded', () => {
		assert.deepEqual(runStatusBadge({ exitCode: 0, httpStatusCode: 204 }), {
			label: 'HTTP 204',
			className: 'ok'
		});
		assert.deepEqual(runStatusBadge({ exitCode: 1, httpStatusCode: 500 }), {
			label: 'HTTP 500',
			className: 'failed'
		});
		assert.deepEqual(runStatusBadge({ exitCode: 1, httpStatusCode: 200 }), {
			label: 'HTTP 200',
			className: 'failed'
		});
	});

	it('falls back to the exit code for local runs', () => {
		assert.deepEqual(runStatusBadge({ exitCode: 0, httpStatusCode: null }), {
			label: 'exit 0',
			className: 'ok'
		});
		assert.deepEqual(runStatusBadge({ exitCode: 2, httpStatusCode: null }), {
			label: 'exit 2',
			className: 'failed'
		});
		assert.equal(runStatusBadge({ exitCode: null, httpStatusCode: null }), null);
	});
});
