import { presetRange, setActiveTimezone } from './datetime';

afterEach(() => { jest.useRealTimers(); setActiveTimezone(); });

function at(iso, tz) {
  jest.useFakeTimers().setSystemTime(new Date(iso));
  setActiveTimezone(tz);
}

test('last15 ends yesterday and spans 15 days', () => {
  at('2026-12-10T05:00:00Z', 'UTC');
  expect(presetRange('last15')).toEqual({ startDate: '2026-11-25', endDate: '2026-12-09' });
});

test('thisWeek starts on Monday', () => {
  at('2026-12-10T05:00:00Z', 'UTC'); // Thursday
  expect(presetRange('thisWeek')).toEqual({ startDate: '2026-12-07', endDate: '2026-12-09' });
});

test('thisWeek on a Monday is just today', () => {
  at('2026-12-07T05:00:00Z', 'UTC');
  expect(presetRange('thisWeek')).toEqual({ startDate: '2026-12-07', endDate: '2026-12-07' });
});

test('thisYear and lastYear', () => {
  at('2026-12-10T05:00:00Z', 'UTC');
  expect(presetRange('thisYear')).toEqual({ startDate: '2026-01-01', endDate: '2026-12-09' });
  expect(presetRange('lastYear')).toEqual({ startDate: '2025-01-01', endDate: '2025-12-31' });
});

test('presets follow the network timezone', () => {
  at('2026-12-10T20:00:00Z', 'Asia/Singapore'); // already 11 Dec in Singapore
  expect(presetRange('today')).toEqual({ startDate: '2026-12-11', endDate: '2026-12-11' });
  at('2026-12-10T20:00:00Z', 'America/Los_Angeles');
  expect(presetRange('today')).toEqual({ startDate: '2026-12-10', endDate: '2026-12-10' });
});

test('existing presets are unchanged', () => {
  at('2026-12-10T05:00:00Z', 'UTC');
  expect(presetRange('last7')).toEqual({ startDate: '2026-12-03', endDate: '2026-12-09' });
  expect(presetRange('lastMonth')).toEqual({ startDate: '2026-11-01', endDate: '2026-11-30' });
});
