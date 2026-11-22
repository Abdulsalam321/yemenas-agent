import { normalizeArabic } from '../../../../packages/shared/src';
import { calculateAgeYears, isAtLeastAge } from '../kernel/age';
import { loadConfig } from '../kernel/config';
import { CryptoService } from '../kernel/crypto.service';
import { buildOtpAuthUri, generateTotpCode, generateTotpSecret, verifyTotpCode } from '../kernel/totp';

describe('Unit Tests — Shared Kernel & Crypto (R1)', () => {
  const config = loadConfig({ nodeEnv: 'test' });
  const crypto = new CryptoService(config);

  test('Argon2id hashes with exact OWASP / NFR-01 parameters (m=19456, t=2, p=1)', async () => {
    const hash = await crypto.hashPassword('YamnaStrong#2026');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await crypto.verifyPassword(hash, 'YamnaStrong#2026')).toBe(true);
    expect(await crypto.verifyPassword(hash, 'WrongPassword#2026')).toBe(false);
  });

  test('HMAC-SHA256 & constant-time comparison work reliably', () => {
    const h1 = crypto.hmacSha256('123456');
    const h2 = crypto.hmacSha256('123456');
    const h3 = crypto.hmacSha256('654321');
    expect(h1).toHaveLength(64);
    expect(crypto.timingSafeEqualHex(h1, h2)).toBe(true);
    expect(crypto.timingSafeEqualHex(h1, h3)).toBe(false);
    expect(crypto.timingSafeEqualHex(h1, 'abcd')).toBe(false);
  });

  test('AES-256-GCM encrypts, decrypts, and detects tampering', () => {
    const secret = generateTotpSecret();
    const enc = crypto.encryptAes256Gcm(secret);
    expect(enc.ciphertext).not.toContain(secret);
    expect(crypto.decryptAes256Gcm(enc.ciphertext, enc.iv, enc.tag)).toBe(secret);

    // Flip last hex character of auth tag -> decryption MUST throw
    const badTag = enc.tag.slice(0, -1) + (enc.tag.endsWith('0') ? '1' : '0');
    expect(() => crypto.decryptAes256Gcm(enc.ciphertext, enc.iv, badTag)).toThrow();
  });

  test('RFC 6238 TOTP generates and validates codes across drift window and rejects bad codes', () => {
    const secret = generateTotpSecret();
    const now = Date.UTC(2026, 10, 19, 12, 0, 0);
    const codeNow = generateTotpCode(secret, now);
    const codePrevStep = generateTotpCode(secret, now - 30_000);
    const codeFarPast = generateTotpCode(secret, now - 120_000);

    expect(codeNow).toMatch(/^\d{6}$/);
    expect(verifyTotpCode(secret, codeNow, now)).toBe(true);
    expect(verifyTotpCode(secret, codePrevStep, now, 1)).toBe(true);
    expect(verifyTotpCode(secret, codeFarPast, now, 1)).toBe(false);
    expect(verifyTotpCode(secret, 'abcdef', now)).toBe(false);

    const uri = buildOtpAuthUri('ahmed_ye', secret, 'YAMNA');
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain('issuer=YAMNA');
  });

  test('Strict 18+ age verification handles exact birthday boundary and impossible dates', () => {
    const ref = new Date(Date.UTC(2026, 10, 19)); // 2026-11-19
    expect(calculateAgeYears('2008-11-19', ref)).toBe(18);
    expect(isAtLeastAge('2008-11-19', 18, ref)).toBe(true);
    expect(calculateAgeYears('2008-11-20', ref)).toBe(17);
    expect(isAtLeastAge('2008-11-20', 18, ref)).toBe(false);
    expect(isAtLeastAge('2000-02-29', 18, ref)).toBe(true); // Leap year valid
    expect(isAtLeastAge('2001-02-29', 18, ref)).toBe(false); // Non-leap invalid
    expect(isAtLeastAge('2000-02-30', 18, ref)).toBe(false); // Impossible date
  });

  test('Arabic orthographic normalizer unifies hamza, taa marbuta, alif maqsura, and strips tashkeel', () => {
    expect(normalizeArabic('أَحمَدُ إِلَى الْمَدِينَةِ — صَنْعَاءُ')).toBe('احمد الي المدينه — صنعاء');
    expect(normalizeArabic('تـطـويـل وإبلاغ')).toBe('تطويل وابلاغ');
  });
});
