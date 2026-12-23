import { describe, expect, it } from 'vitest';
import { COUNTRY_CODES, countries, countryName, flagEmoji, isCountryCode } from '../src/index.js';

describe('страны', () => {
  it('список без повторов и только из двух заглавных букв', () => {
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
    expect(COUNTRY_CODES.every((c: string) => /^[A-Z]{2}$/.test(c))).toBe(true);
  });

  it('принимает коды из списка в любом регистре и отвергает прочее', () => {
    expect(isCountryCode('UA')).toBe(true);
    expect(isCountryCode('ua')).toBe(true);
    expect(isCountryCode('XX')).toBe(false);
    expect(isCountryCode('U')).toBe(false);
    expect(isCountryCode(42)).toBe(false);
  });

  it('флаг — региональные индикаторы кода', () => {
    expect(flagEmoji('UA')).toBe('\u{1F1FA}\u{1F1E6}');
    expect(flagEmoji('ua')).toBe(flagEmoji('UA'));
    expect(flagEmoji('нет')).toBe('');
  });

  it('названия на русском, список отсортирован', () => {
    expect(countryName('UA')).toMatch(/Украина/i);
    const list = countries('ru');
    expect(list.length).toBe(COUNTRY_CODES.length);
    const names = list.map((x: { name: string }) => x.name);
    expect([...names].sort(new Intl.Collator('ru').compare)).toEqual(names);
  });
});
