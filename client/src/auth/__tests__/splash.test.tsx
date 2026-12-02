import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';

import { Splash, SPLASH_DELAY_MS } from '../Splash';

it('the mark is delayed, so a fast session check shows only the background', () => {
  render(
    <MemoryRouter>
      <Splash />
    </MemoryRouter>,
  );
  const splash = screen.getByRole('status', { name: 'Loading' });
  const mark = splash.querySelector('.splash-mark') as HTMLElement;
  expect(SPLASH_DELAY_MS).toBe(250);
  expect(mark.style.animationDelay).toBe('250ms');
  expect(splash.className).toContain('min-h-dvh');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});
