import { describe, expect, it } from 'vitest';
import { lyricAt, parseLrc } from '../../src/ui/songs/lyrics';

describe('строки вокала из lyrics.lrc', () => {
  it('читает минуты, секунды и доли секунды, пропускает метаданные и испорченные строки', () => {
    const lrc = '[ti:Title]\r\n[01:00.125] End \r\n[00:61]ошибка\n[00:08.81]Start\n[00:10]Next';
    expect(parseLrc(lrc)).toEqual([
      { t: 8.81, text: 'Start' }, { t: 10, text: 'Next' }, { t: 60.125, text: 'End' },
    ]);
  });

  it('скрывает текст во вступлении и проигрышах, находит строку при повторе куска', () => {
    const lines = parseLrc('[00:08.93]One\n[00:13.27]Two\n[00:16.5]\n[01:01.30]Three\n[01:04]');
    expect(lyricAt([], 12)).toBe('');
    expect(lyricAt(lines, 8.92)).toBe('');
    expect(lyricAt(lines, 8.93)).toBe('One');
    expect(lyricAt(lines, 16.5)).toBe('');
    expect(lyricAt(lines, 63)).toBe('Three');
    expect(lyricAt(lines, 64)).toBe('');
    expect(lyricAt(lines, 15)).toBe('Two');
  });
});
