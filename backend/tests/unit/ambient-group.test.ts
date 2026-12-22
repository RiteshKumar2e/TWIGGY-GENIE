import { describe, expect, it } from 'vitest';
import { classifyWeather, mealMoment, suggestionsFor } from '../../src/services/ambient.service.js';
import { cleanName } from '../../src/services/group.service.js';

/** IST is UTC+05:30, so these UTC instants map to fixed Indian clock times. */
const ist = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 22, hh, mm) - (5 * 60 + 30) * 60_000);

describe('time-of-day suggestions', () => {
  it('maps the Indian clock to meal moments, whatever the server time zone', () => {
    expect(mealMoment(ist(8))).toBe('breakfast');
    expect(mealMoment(ist(13, 30))).toBe('lunch');
    expect(mealMoment(ist(17))).toBe('evening snacks');
    expect(mealMoment(ist(20, 15))).toBe('dinner');
    expect(mealMoment(ist(1))).toBe('late night');
    expect(mealMoment(ist(23, 30))).toBe('late night');
  });

  it('classifies weather from temperature, WMO code and rain', () => {
    expect(classifyWeather(24, 63, 0)).toBe('rain');
    expect(classifyWeather(24, 0, 1.2)).toBe('rain');
    expect(classifyWeather(36, 1, 0)).toBe('hot');
    expect(classifyWeather(12, 2, 0)).toBe('cold');
    expect(classifyWeather(24, 2, 0)).toBe('pleasant');
  });

  it('puts the weather idea first and always returns four distinct prompts', () => {
    const rainy = suggestionsFor({ local_time: 'Tue 5:10 pm IST', moment: 'evening snacks', weather: { city: 'Mumbai', temperature_c: 26, kind: 'rain', summary: 'raining, 26°C' } });
    expect(rainy).toHaveLength(4);
    expect(new Set(rainy).size).toBe(4);
    expect(rainy[0]).toMatch(/baarish/i);
    const noWeather = suggestionsFor({ local_time: 'Tue 8:00 am IST', moment: 'breakfast', weather: null });
    expect(noWeather[0]).toMatch(/breakfast/i);
  });
});

describe('group order names', () => {
  it('strips markup and control characters and caps length', () => {
    expect(cleanName('  <b>Asha</b>\u0007  ')).toBe('bAsha/b');
    expect(cleanName('a'.repeat(80))).toHaveLength(40);
    expect(cleanName('   ')).toBe('');
  });
});
