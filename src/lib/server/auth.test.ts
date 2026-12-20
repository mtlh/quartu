import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	bearerToken,
	githubConfig,
	hashToken,
	loginErrorLocation,
	newToken,
	randomHex,
	safeEqual,
	safeNext,
	shouldTouchTokenLastUsed,
	TOKEN_LAST_USED_TOUCH_INTERVAL_MS
} from './auth.ts';

describe('githubConfig', () => {
	it('returns null without both credentials', () => {
		assert.equal(githubConfig(undefined), null);
		assert.equal(githubConfig({}), null);
		assert.equal(githubConfig({ QUARTU_GITHUB_CLIENT_ID: 'id' }), null);
		assert.equal(githubConfig({ QUARTU_GITHUB_CLIENT_SECRET: 's' }), null);
		assert.equal(
			githubConfig({ QUARTU_GITHUB_CLIENT_ID: ' ', QUARTU_GITHUB_CLIENT_SECRET: 's' }),
			null
		);
	});

	it('parses the allow-list (trimmed, lowercased, blanks dropped)', () => {
		const cfg = githubConfig({
			QUARTU_GITHUB_CLIENT_ID: ' id ',
			QUARTU_GITHUB_CLIENT_SECRET: 'secret',
			QUARTU_ALLOWED_GITHUB_USERS: ' Alice, ,BOB ,'
		});
		assert.deepEqual(cfg, {
			clientId: 'id',
			clientSecret: 'secret',
			allowedUsers: ['alice', 'bob']
		});
	});
});

describe('safeNext', () => {
	it('allows only same-site absolute paths', () => {
		assert.equal(safeNext(null), '/');
		assert.equal(safeNext(undefined), '/');
		assert.equal(safeNext('/'), '/');
		assert.equal(safeNext('/overview'), '/overview');
		assert.equal(safeNext('/jobs/abc?x=1'), '/jobs/abc?x=1');
		assert.equal(safeNext('//evil.example'), '/');
		assert.equal(safeNext('/\\evil.example'), '/');
		assert.equal(safeNext('overview'), '/');
		assert.equal(safeNext('https://evil.example'), '/');
	});
});

describe('loginErrorLocation', () => {
	const stateError = '/login?error=github_state';

	it('omits next when it is missing or root', () => {
		assert.equal(loginErrorLocation('github_state', null), stateError);
		assert.equal(loginErrorLocation('github_state', undefined), stateError);
		assert.equal(loginErrorLocation('github_state', '/'), stateError);
	});

	it('keeps the error param first and URL-encodes next', () => {
		assert.equal(
			loginErrorLocation('github_state', '/settings'),
			'/login?error=github_state&next=%2Fsettings'
		);
		assert.equal(
			loginErrorLocation('not_allowed', '/jobs/a b?x=1&y=2'),
			'/login?error=not_allowed&next=%2Fjobs%2Fa%20b%3Fx%3D1%26y%3D2'
		);
	});

	it('drops unsafe next targets instead of preserving them', () => {
		for (const unsafe of [
			'//evil.example',
			'/\\evil.example',
			'https://evil.example',
			'evil.example'
		]) {
			assert.equal(loginErrorLocation('github_state', unsafe), stateError);
		}
	});
});

describe('hashToken / safeEqual', () => {
	it('hashToken is the SHA-256 hex digest (known vector)', () => {
		assert.equal(
			hashToken('abc'),
			'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
		);
	});

	it('safeEqual compares in constant time shape', () => {
		assert.equal(safeEqual('abc', 'abc'), true);
		assert.equal(safeEqual('', ''), true);
		assert.equal(safeEqual('abc', 'abd'), false);
		assert.equal(safeEqual('abc', 'abcd'), false);
	});
});

describe('randomHex / newToken', () => {
	it('randomHex returns lowercase hex of twice the byte count', () => {
		assert.match(randomHex(4), /^[0-9a-f]{8}$/);
		assert.equal(randomHex(0), '');
	});

	it('newToken carries the prefix and 24 random bytes as hex', () => {
		assert.match(newToken(), /^qt_[0-9a-f]{48}$/);
		assert.match(newToken('zz'), /^zz_[0-9a-f]{48}$/);
	});
});

describe('shouldTouchTokenLastUsed', () => {
	const now = Date.parse('2026-12-18T12:00:00.000Z');

	it('touches missing, invalid or stale timestamps', () => {
		assert.equal(shouldTouchTokenLastUsed(null, now), true);
		assert.equal(shouldTouchTokenLastUsed(undefined, now), true);
		assert.equal(shouldTouchTokenLastUsed('not-a-date', now), true);
		assert.equal(
			shouldTouchTokenLastUsed(
				new Date(now - TOKEN_LAST_USED_TOUCH_INTERVAL_MS).toISOString(),
				now
			),
			true
		);
		assert.equal(shouldTouchTokenLastUsed(new Date(now - 3_600_000).toISOString(), now), true);
	});

	it('skips the write while the timestamp is fresh', () => {
		assert.equal(
			shouldTouchTokenLastUsed(
				new Date(now - TOKEN_LAST_USED_TOUCH_INTERVAL_MS + 1).toISOString(),
				now
			),
			false
		);
		assert.equal(shouldTouchTokenLastUsed(new Date(now).toISOString(), now), false);
		assert.equal(shouldTouchTokenLastUsed(new Date(now + 5_000).toISOString(), now), false);
	});
});

describe('bearerToken', () => {
	const req = (authorization: string | null) =>
		new Request('https://example.test/', {
			headers: authorization === null ? {} : { authorization }
		});

	it('extracts the token, case-insensitively on the scheme', () => {
		assert.equal(bearerToken(req('Bearer qt_abc')), 'qt_abc');
		assert.equal(bearerToken(req('bearer qt_abc')), 'qt_abc');
		assert.equal(bearerToken(req('BEARER  qt_abc ')), 'qt_abc');
	});

	it('rejects other schemes and empty tokens', () => {
		assert.equal(bearerToken(req(null)), null);
		assert.equal(bearerToken(req('Basic qt_abc')), null);
		assert.equal(bearerToken(req('Bearer')), null);
		assert.equal(bearerToken(req('Bearer ')), null);
		assert.equal(bearerToken(req('')), null);
	});
});
