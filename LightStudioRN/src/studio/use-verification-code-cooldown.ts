import React from 'react';

export const VERIFICATION_CODE_COOLDOWN_SECONDS = 60;

export function useVerificationCodeCooldown() {
  const [endsAt, setEndsAt] = React.useState(0);
  const [currentTime, setCurrentTime] = React.useState(() => Date.now());

  React.useEffect(() => {
    if (!endsAt) return;
    const timer = setInterval(() => {
      const next = Date.now();
      setCurrentTime(next);
      if (next >= endsAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [endsAt]);

  const start = React.useCallback(() => {
    const now = Date.now();
    setCurrentTime(now);
    setEndsAt(now + VERIFICATION_CODE_COOLDOWN_SECONDS * 1000);
  }, []);

  const secondsLeft = Math.max(0, Math.ceil((endsAt - currentTime) / 1000));
  return { secondsLeft, coolingDown: secondsLeft > 0, start };
}
