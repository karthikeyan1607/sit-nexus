import { useEffect, useState } from 'react';
import { getTodayLocalDateString } from './dailyUpdates';

/**
 * Tracks the active local calendar date (YYYY-MM-DD) and automatically
 * rolls over at local midnight or when the browser tab regains focus/visibility.
 * Ensures overnight open tabs never retain yesterday's date in Daily Updates.
 */
export function useLocalCalendarDate(): string {
  const [todayDate, setTodayDate] = useState<string>(() => getTodayLocalDateString());

  useEffect(() => {
    const syncDate = () => {
      const current = getTodayLocalDateString();
      setTodayDate((prev) => (prev === current ? prev : current));
    };

    // Schedule exact check shortly after local midnight
    const now = new Date();
    const nextMidnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      1,
      0
    );
    const msUntilMidnight = Math.max(1000, nextMidnight.getTime() - now.getTime());
    const midnightTimer = setTimeout(syncDate, msUntilMidnight);

    // Periodic fallback check in case system sleep shifts timers
    const intervalId = setInterval(syncDate, 60_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncDate();
      }
    };

    window.addEventListener('focus', syncDate);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearTimeout(midnightTimer);
      clearInterval(intervalId);
      window.removeEventListener('focus', syncDate);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [todayDate]);

  return todayDate;
}
