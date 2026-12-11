import { getTimes } from 'suncalc';
import type { UiColorMode } from './types';

export type ResolvedColorMode = 'light' | 'dark';

interface Coordinates { latitude: number; longitude: number }

export interface SolarAppearance {
  colorMode: ResolvedColorMode;
  usesLocalSchedule: boolean;
  sunrise: Date | null;
  sunset: Date | null;
  nextSwitch: number | undefined;
}

export function solarAppearanceAt(now: Date, deviceLocation: Coordinates | null = null): SolarAppearance {
  if (!deviceLocation) {
    const hour = now.getHours();
    const daytime = hour >= 6 && hour < 18;
    const next = new Date(now.getTime());
    if (hour >= 18) next.setDate(next.getDate() + 1);
    next.setHours(daytime ? 18 : 6, 0, 0, 0);
    return { colorMode: daytime ? 'light' : 'dark', usesLocalSchedule: true, sunrise: null, sunset: null, nextSwitch: next.getTime() };
  }
  const { latitude, longitude } = deviceLocation;
  const utcOffset = -now.getTimezoneOffset();
  const { sunrise, sunset, alwaysUp, alwaysDown } = getTimes(now, latitude, longitude, 0, utcOffset);
  const time = now.getTime();
  const rising = sunrise?.getTime();
  const setting = sunset?.getTime();
  const day = alwaysUp || (!alwaysDown && (rising !== undefined || setting !== undefined)
    && (rising === undefined || time >= rising) && (setting === undefined || time < setting));
  const nextSwitch = [rising, setting].find((boundary) => boundary !== undefined && boundary > time);
  return { colorMode: day ? 'light' : 'dark', usesLocalSchedule: false, sunrise, sunset, nextSwitch };
}

export function formatSolarAppearance(solar: SolarAppearance) {
  if (solar.usesLocalSchedule) return '设备本地时间，06:00 切换白昼，18:00 切换黑夜';
  const clock = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const times = [solar.sunrise && `日出 ${clock.format(solar.sunrise)}`, solar.sunset && `日落 ${clock.format(solar.sunset)}`].filter(Boolean);
  return ['设备所在地', ...times].join('，');
}

export function createColorModeController(
  render: (colorMode: ResolvedColorMode, solar: SolarAppearance | null) => void,
  browser: Window = window,
) {
  const system = browser.matchMedia?.('(prefers-color-scheme: dark)');
  let preference: UiColorMode = 'light';
  let timer: number | undefined;
  let location: Coordinates | null = null;
  let locating = false;
  let preferenceRevision = 0;

  function refresh() {
    if (timer !== undefined) browser.clearTimeout(timer);
    timer = undefined;
    if (preference === 'auto') {
      const now = new Date();
      const solar = solarAppearanceAt(now, location);
      render(solar.colorMode, solar);
      const next = solar.nextSwitch === undefined ? 60_000 : Math.max(1, solar.nextSwitch - now.getTime());
      timer = browser.setTimeout(refresh, Math.min(next, 60_000));
      return;
    }
    render(preference === 'system' ? (system?.matches ? 'dark' : 'light') : preference, null);
  }

  function requestLocation() {
    const geolocation = browser.navigator.geolocation;
    if (preference !== 'auto' || !geolocation || locating || location) return;
    const revision = preferenceRevision;
    const done = () => {
      if (revision === preferenceRevision) locating = false;
    };
    locating = true;
    try {
      geolocation.getCurrentPosition(({ coords }) => {
        if (revision !== preferenceRevision) return;
        done();
        location = { latitude: coords.latitude, longitude: coords.longitude };
        refresh();
      }, done, { enableHighAccuracy: false, timeout: 6000, maximumAge: 60 * 60 * 1000 });
    } catch { done(); }
  }

  async function locateIfGranted(revision: number) {
    try {
      const permission = await browser.navigator.permissions?.query({ name: 'geolocation' });
      if (revision === preferenceRevision && permission?.state === 'granted') requestLocation();
    } catch { /* Use the local schedule when permission status is unavailable. */ }
  }

  function setMode(mode: UiColorMode) {
    if (mode !== preference) {
      preference = mode;
      preferenceRevision++;
      location = null;
      locating = false;
      if (mode === 'auto') void locateIfGranted(preferenceRevision);
    }
    refresh();
  }

  function onSystemChange() {
    if (preference === 'system') refresh();
  }
  if (system?.addEventListener) system.addEventListener('change', onSystemChange);
  else system?.addListener?.(onSystemChange);
  browser.addEventListener('focus', refresh);
  browser.document.addEventListener('visibilitychange', () => {
    if (!browser.document.hidden) refresh();
  });

  return { setMode, requestLocation };
}
