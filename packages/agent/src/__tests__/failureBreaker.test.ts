import { describe, expect, it } from 'vitest';

import { errorSignature, FailureBreaker, REPEAT_LIMIT, targetOf } from '../extensions/failureBreaker.js';

describe('targetOf：这次调用的对象', () => {
  it('有网址按网站算，不按具体网址', () => {
    expect(targetOf('fetch_url', { url: 'https://drromie.com/blog/' }).key)
      .toBe(targetOf('fetch_url', { url: 'https://DrRomie.com/2026/11/', max_chars: 4000 }).key);
    expect(targetOf('fetch_url', { url: 'https://drromie.com/' }).key)
      .not.toBe(targetOf('fetch_url', { url: 'https://linkedin.com/in/x' }).key);
  });

  it('没有网址按参数完全一样算，键的顺序不影响', () => {
    expect(targetOf('bash', { command: 'ls', timeout: 15 }).key).toBe(targetOf('bash', { timeout: 15, command: 'ls' }).key);
    expect(targetOf('bash', { command: 'ls' }).key).not.toBe(targetOf('bash', { command: 'ls -a' }).key);
    expect(targetOf('read', { path: 'a.md' }).key).not.toBe(targetOf('bash', { path: 'a.md' }).key);
  });
});

describe('errorSignature：报错的指纹', () => {
  it('数字去掉再比：超时 300 秒和 280 秒算一样', () => {
    expect(errorSignature('Command timed out after 300 seconds')).toBe(errorSignature('Command timed out after 280 seconds'));
  });

  it('只剩退出码的报错不算（grep 没搜到也是退出码 1）', () => {
    expect(errorSignature('(no output)\n\nCommand exited with code 1')).toBe('(no output)');
    expect(errorSignature('\nCommand exited with code 1\n')).toBeNull();
  });
});

describe('FailureBreaker', () => {
  it('同一个网站第一次失败不说话，第二次附提醒，第三次调用前就拦下', () => {
    const breaker = new FailureBreaker();
    const fail = (url: string, text = '读不到这个网页：本机读失败（HTTP 403）') =>
      breaker.recordFailure({ tool: 'fetch_url', input: { url }, text });
    expect(breaker.check('fetch_url', { url: 'https://drromie.com/blog/' })).toBeNull();
    expect(fail('https://drromie.com/blog/')).toBeNull();
    expect(fail('https://drromie.com/blog/2026/11/')).toMatch(/第 2 次出同样的失败/);
    expect(breaker.check('fetch_url', { url: 'https://drromie.com/' })).toMatch(/^没有执行：.*drromie\.com 已经失败 2 次/);
    // 别的网站不受影响
    expect(breaker.check('fetch_url', { url: 'https://www.linkedin.com/in/drromie' })).toBeNull();
  });

  it('同一种报错换了目标：第二次只提醒、不拦', () => {
    const breaker = new FailureBreaker();
    const text = 'Command timed out after 300 seconds';
    expect(breaker.recordFailure({ tool: 'bash', input: { command: 'curl -o a.mp3 x' }, text })).toBeNull();
    expect(breaker.recordFailure({ tool: 'bash', input: { command: 'curl -C - -o a.mp3 x' }, text: 'Command timed out after 280 seconds' }))
      .toMatch(/不要再用同样的办法试/);
    expect(breaker.check('bash', { command: 'curl -C - -o a.mp3 y' })).toBeNull();
  });

  it('同一条命令失败两次，第三次拦下', () => {
    const breaker = new FailureBreaker();
    const input = { command: 'ffmpeg -i a.mp3 b.wav' };
    breaker.recordFailure({ tool: 'bash', input, text: 'a.mp3: No such file' });
    breaker.recordFailure({ tool: 'bash', input, text: 'a.mp3: No such file' });
    expect(breaker.check('bash', input)).toMatch(/同样的参数/);
  });

  it('grep 两次没搜到（只有退出码）不算同一种报错', () => {
    const breaker = new FailureBreaker();
    expect(breaker.recordFailure({ tool: 'bash', input: { command: 'grep -rn a .' }, text: '\nCommand exited with code 1' })).toBeNull();
    expect(breaker.recordFailure({ tool: 'bash', input: { command: 'grep -rn b .' }, text: '\nCommand exited with code 1' })).toBeNull();
  });

  it('新的一次回答清零', () => {
    const breaker = new FailureBreaker();
    for (let i = 0; i < REPEAT_LIMIT; i++) breaker.recordFailure({ tool: 'fetch_url', input: { url: 'https://a.com/x' }, text: '403' });
    expect(breaker.check('fetch_url', { url: 'https://a.com/y' })).not.toBeNull();
    breaker.reset();
    expect(breaker.check('fetch_url', { url: 'https://a.com/y' })).toBeNull();
  });

  it('英文', () => {
    const breaker = new FailureBreaker('en');
    breaker.recordFailure({ tool: 'fetch_url', input: { url: 'https://a.com/x' }, text: '403' });
    expect(breaker.recordFailure({ tool: 'fetch_url', input: { url: 'https://a.com/z' }, text: '403' })).toMatch(/^This is the 2nd time fetch_url/);
    expect(breaker.check('fetch_url', { url: 'https://a.com/' })).toMatch(/^Not run: fetch_url already failed 2 times on a\.com/);
  });
});
